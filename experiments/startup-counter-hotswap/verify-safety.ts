import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "./build.ts";
import { startChild } from "./child.ts";
import { type Notice, startHost } from "./host.ts";
import { CONTROL_FD } from "./protocol.ts";

type Host = Awaited<ReturnType<typeof startHost>>;

async function save(path: string, text: string) {
  await writeFile(`${path}.save`, text);
  await rename(`${path}.save`, path);
}

async function bounded<T>(result: Promise<T>, budget = 6500) {
  const { promise, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new Error("regression check exceeded deadline")), budget);
  try {
    return await Promise.race([result, promise]);
  } finally {
    clearTimeout(timer);
  }
}

async function withIncumbent(node: string, source: string, original: string, test: (host: Host, notices: Notice[]) => Promise<void>) {
  await save(source, original);
  const notices: Notice[] = [];
  const host = await startHost({ node, source, notice: (message) => notices.push(message), budget: 5500 });
  try {
    assert.equal((await host.event(1)).count, 1);
    await test(host, notices);
  } finally {
    await host.close();
  }
}

async function assertStopped(host: Host, expected: RegExp, scratch: string) {
  const queued = [host.event(2), host.event(2)];
  await bounded(Promise.all(queued.map((event) => assert.rejects(event, expected))));
  assert.throws(() => process.kill(host.child.pid, 0), { code: "ESRCH" });
  assert.notEqual(await bounded(host.exited), 0);
  assert.equal(host.snapshot().count, 1);
  assert.equal(host.snapshot().lastEvent, 1);
  await host.close();
  await assert.rejects(readdir(scratch), { code: "ENOENT" });
}

async function logging(node: string, source: string, original: string) {
  await withIncumbent(node, source, original, async (host) => {
    const text = `console.log("ordinary module log");\n${original.replace(
      "const count = input;",
      `console.log('{"id":5,"message":{"kind":"counted","event":2,"count":999}}');\n          const count = input;`,
    )}`;
    await save(source, text);
    const result = await bounded(host.event(2));
    assert.equal(result.epoch, 2);
    assert.equal(result.count, 2);
    assert.equal((await bounded(host.event(3))).count, 3);
    await host.close();
    assert.equal(await host.exited, 0);
    console.log("ordinary logs and reply-shaped output did not affect control");
  });
}

function supersededCandidate(original: string, source: string, retiring: string, release: string) {
  const path = JSON.stringify(source);
  const temporary = JSON.stringify(`${source}.supersede`);
  const edited = original.replace(
    "const registration =",
    `if (!existsSync(${JSON.stringify(release)})) {
      writeFileSync(${temporary}, "export const unfinished = ;");
      renameSync(${temporary}, ${path});
      context.resources.own({ async cleanup() {
        writeFileSync(${JSON.stringify(retiring)}, "retiring\\n");
        while (!existsSync(${JSON.stringify(release)})) await new Promise(resolve => setTimeout(resolve, 5));
        return { success: true, data: undefined };
      } });
    } else appendFileSync(${JSON.stringify(retiring)}, "restaged\\n");
    const registration =`,
  );
  return `import { appendFileSync, existsSync, renameSync, writeFileSync } from "node:fs";\n${edited}`;
}

async function waitForMarker(path: string) {
  const deadline = performance.now() + 6500;
  while (!(await Bun.file(path).exists())) {
    assert(performance.now() < deadline, "superseded candidate did not enter retirement");
    await Bun.sleep(5);
  }
}

async function restoredSave(node: string, source: string, original: string) {
  const retiring = join(dirname(source), "superseded-retiring");
  const release = join(dirname(source), "retirement-release");
  const b = supersededCandidate(original, source, retiring, release);
  await withIncumbent(node, source, original, async (host, notices) => {
    const incumbent = host.snapshot().active;
    assert(incumbent);
    await save(source, b);
    await waitForMarker(retiring);
    assert.equal(await readFile(source, "utf8"), "export const unfinished = ;");
    await save(source, b);
    assert.deepEqual(host.snapshot(), { active: incumbent, count: 1, lastEvent: 1 });
    assert.equal(notices.length, 1);
    assert.equal(notices[0]?.kind, "activated");

    // Delivery waits for the next independent scan, which starts after the held retirement.
    const [result] = await bounded(Promise.all([host.event(2), writeFile(release, "")]));
    assert.equal(result.epoch, 3, "the restored save must replace the incumbent, not the superseded epoch");
    const activated = notices[1];
    assert(activated?.kind === "activated");
    assert.deepEqual(activated.retired, { epoch: incumbent.epoch, digest: incumbent.digest });
    assert.equal(activated.epoch, result.epoch);
    assert.equal(activated.digest, result.digest);
    assert.equal(result.count, 2);
    for (const id of [3, 4]) assert.equal((await bounded(host.event(id))).epoch, 3);
    assert.equal(notices.length, 2);
    assert.equal(await readFile(retiring, "utf8"), "retiring\nrestaged\n");
    await host.close();
    assert.equal(await host.exited, 0);
    assert.throws(() => process.kill(host.child.pid, 0), { code: "ESRCH" });
    await assert.rejects(readdir(dirname(incumbent.artifact)), { code: "ENOENT" });
    console.log("restored save: epoch 2 retired without routing; epoch 3 activated once and served events 2–4");
  });
}

async function unchangedCompileFailure(node: string, source: string, original: string) {
  await withIncumbent(node, source, original, async (host, notices) => {
    await save(source, "export const unfinished = ;");
    for (const id of [2, 3, 4]) assert.equal((await bounded(host.event(id))).epoch, 1);
    assert.equal(notices.length, 2);
    assert.equal(notices[1]?.kind, "save-rejected");
    console.log("unchanged compile failure: rejected once across three scans; incumbent served events 2–4");
  });
}

async function staleEvents(node: string, scratch: string, source: string, original: string) {
  const a = { epoch: 1, ...(await build(original, source, scratch)) };
  const b = { epoch: 2, ...(await build(original.replace("count + 1", "1 + count"), source, scratch)) };
  const child = await startChild(node, false, 3000);
  try {
    assert.equal((await child.send({ kind: "stage", ...a })).kind, "staged");
    assert.equal((await child.send({ kind: "stage", ...b })).kind, "staged");
    assert.equal((await child.send({ kind: "retire", epoch: a.epoch, digest: a.digest })).kind, "retired");
    for (const epoch of [a.epoch, b.epoch]) {
      const stale = await child.send({ kind: "event", epoch, digest: a.digest, event: 4, count: 3 });
      assert.deepEqual(stale, { kind: "rejected", epoch, digest: a.digest, reason: "generation not owned" });
    }
    const fresh = await child.send({ kind: "event", epoch: b.epoch, digest: b.digest, event: 4, count: 3 });
    assert.deepEqual(fresh, { kind: "counted", epoch: b.epoch, digest: b.digest, event: 4, count: 4 });
    console.log("retired epoch and mismatched digest rejected; active generation still answers");
  } finally {
    await child.close();
    assert.equal(await child.exited, 0);
  }
}

async function brokenFrames(node: string, source: string, original: string) {
  const frames = [
    { label: "malformed stage frame", wire: "{bad json\n", expected: /host stopped/ },
    { label: "wrong pending stage ID", wire: '{"id":999,"message":{"kind":"ready","pid":1}}\n', expected: /host stopped/ },
    { label: "malformed reply shape", wire: '{"id":3,"message":{"kind":"staged","revision":42}}\n', expected: /host stopped/ },
    { label: "truncated control frame", wire: '{"id":3', expected: /host stopped/ },
  ];
  for (const { label, wire, expected } of frames) {
    await withIncumbent(node, source, original, async (host) => {
      const active = host.snapshot().active;
      assert(active);
      const disconnect = label === "truncated control frame" ? `closeSync(${CONTROL_FD});` : "";
      await save(source, `import { closeSync, writeSync } from "node:fs";\nwriteSync(${CONTROL_FD}, ${JSON.stringify(wire)});\n${disconnect}\n${original}`);
      await assertStopped(host, expected, dirname(active.artifact));
      console.log(`${label}: child reaped, scratch removed, count unchanged`);
    });
  }
  await withIncumbent(node, source, original.replace("data: next", "data: input === 1 ? next + 1 : next"), async (host) => {
    const active = host.snapshot().active;
    assert(active);
    await assertStopped(host, /reply does not match pending command|host stopped/, dirname(active.artifact));
    console.log("wrong event count: child reaped, scratch removed, count unchanged");
  });
}

async function failedCleanups(node: string, source: string, original: string) {
  for (const body of [
    "return { success: false, error: { code: 'cleanup-failed' } };",
    "throw new Error('test cleanup throw');",
    "await new Promise(() => {});",
  ]) {
    await withIncumbent(node, source, original, async (host) => {
      const active = host.snapshot().active;
      assert(active);
      const marker = join(dirname(source), "cleanup-attempted");
      await rm(marker, { force: true });
      await save(
        source,
        `import { writeFileSync } from "node:fs";\n${original.replace(
          "const registration =",
          `
        const owned = setInterval(() => {}, 50);
        context.resources.own({ async cleanup() {
          writeFileSync(${JSON.stringify(marker)}, String(owned !== undefined));
          ${body}
        } });
        throw new Error("test startup refusal");
        const registration =`,
        )}`,
      );
      await assertStopped(host, /host stopped/, dirname(active.artifact));
      assert.equal(await readFile(marker, "utf8"), "true");
      console.log(`failed owned cleanup (${body}): child reaped, scratch removed, count unchanged`);
    });
  }
}

function deadlineCases(original: string, marker: string) {
  const note = (text: string) => `appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(`${text}\n`)});`;
  const imports = 'import { appendFileSync } from "node:fs";\n';
  const wait = "await new Promise(resolve => setTimeout(resolve, 2700));";
  const load = `${imports}${note("entered")}\n${wait}\n${note("late")}\n${original}`;
  const activation = (body: string) => `${imports}${original.replace("const registration =", `${note("entered")}\n${body}\nconst registration =`)}`;
  return [
    { label: "late module load", text: load, markers: "entered\n" },
    {
      label: "late activation with leaking ownership",
      text: activation(`${wait}
        const owned = setInterval(() => { ${note("tick")} }, 50);
        context.resources.own({ async cleanup() {
          ${note("late cleanup")}
          return { success: false, error: { code: 'cleanup-failed' } };
        } });
        throw new Error(String(owned));`),
      markers: "entered\n",
    },
    {
      label: "late activation settling during clean rollback",
      text: activation(`
        context.resources.own({ async cleanup() {
          await new Promise(resolve => setTimeout(resolve, 1400));
          ${note("cleaned")}
          return { success: true, data: undefined };
        } });
        ${wait}
        ${note("settled")}
        throw new Error("late refusal");`),
      markers: "entered\nsettled\ncleaned\n",
    },
  ];
}

async function startupDeadlines(node: string, source: string, original: string) {
  const marker = join(dirname(source), "startup-work");
  for (const { label, text, markers } of deadlineCases(original, marker)) {
    await rm(marker, { force: true });
    await withIncumbent(node, source, original, async (host, notices) => {
      const active = host.snapshot().active;
      assert(active);
      await save(source, text);
      await assertStopped(host, /host stopped/, dirname(active.artifact));
      assert.equal(await readFile(marker, "utf8"), markers);
      assert.equal(notices.length, 2);
      assert.match(notices[1]?.kind === "save-rejected" ? notices[1].reason : "", /^session stopped; restart:/);
      console.log(`${label}: terminal (not ordinary refusal), child reaped before queued events rejected, scratch removed, count unchanged`);
    });
  }
}

async function settledRefusal(node: string, source: string, original: string) {
  const marker = join(dirname(source), "settled-cleanup");
  await withIncumbent(node, source, original, async (host, notices) => {
    const text = `import { writeFileSync } from "node:fs";\n${original.replace(
      "const registration =",
      `
      const owned = setInterval(() => {}, 50);
      context.resources.own({ async cleanup() {
        clearInterval(owned);
        writeFileSync(${JSON.stringify(marker)}, "disposed");
        return { success: true, data: undefined };
      } });
      throw new Error("settled startup refusal");
      const registration =`,
    )}`;
    await save(source, text);
    const result = await bounded(host.event(2));
    assert.equal(result.epoch, 1);
    assert.equal(result.count, 2);
    for (const id of [3, 4]) assert.equal((await bounded(host.event(id))).epoch, 1);
    assert.equal(await readFile(marker, "utf8"), "disposed");
    assert.deepEqual(notices.slice(1), [{ kind: "save-rejected", reason: "startup refused" }]);
    await host.close();
    assert.equal(await host.exited, 0);
    console.log("settled startup refusal: rejected once, owned cleanup disposed the interval, incumbent served events 2–4, normal exit");
  });
}

async function startupSignal(node: string, root: string, original: string, signal: "SIGINT" | "SIGTERM") {
  const source = join(root, "handler.ts");
  const marker = join(root, "boot.pid");
  await save(
    source,
    `import { writeFileSync } from "node:fs";\n${original.replace(
      "const registration =",
      `
    writeFileSync(${JSON.stringify(marker)}, String(process.pid));
    await new Promise(resolve => setTimeout(resolve, 1500));
    const registration =`,
    )}`,
  );
  const dev = Bun.spawn([process.execPath, fileURLToPath(new URL("./dev.ts", import.meta.url))], {
    env: { ...process.env, TMPDIR: root, PYLONS_INSPECTOR_NODE: node, PYLONS_COUNTER_SOURCE: source },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  try {
    let pid: number | undefined;
    for (let attempt = 0; attempt < 300 && !pid; attempt++) {
      pid = Number(await readFile(marker, "utf8").catch(() => ""));
      if (!pid) await Bun.sleep(10);
    }
    assert(pid, "missing startup marker");
    assert((await readdir(root)).some((name) => name.startsWith("pylons-counter-")));
    dev.kill(signal);
    assert.equal(await bounded(dev.exited, 4000), signal === "SIGINT" ? 130 : 143);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert(!(await readdir(root)).some((name) => name.startsWith("pylons-counter-")));
    assert.equal(await new Response(dev.stdout).text(), "");
    console.log(`${signal} during initial activation: CLI and child reaped, scratch removed`);
  } finally {
    if (dev.exitCode === null) dev.kill("SIGKILL");
    await dev.exited;
  }
}

const node = process.env.PYLONS_INSPECTOR_NODE;
assert(node, "set PYLONS_INSPECTOR_NODE to installed Node 26.13.0");
const root = await mkdtemp(join(tmpdir(), "pylons-safety-proof-"));
try {
  const source = join(root, "handler.ts");
  const original = await readFile(new URL("./handler.ts", import.meta.url), "utf8");
  await restoredSave(node, source, original);
  await unchangedCompileFailure(node, source, original);
  await logging(node, source, original);
  await staleEvents(node, root, source, original);
  await brokenFrames(node, source, original);
  await failedCleanups(node, source, original);
  await startupDeadlines(node, source, original);
  await settledRefusal(node, source, original);
  const signals: ("SIGINT" | "SIGTERM")[] = ["SIGINT", "SIGTERM"];
  for (const signal of signals) {
    const signalRoot = await mkdtemp(join(root, "signal-"));
    await startupSignal(node, signalRoot, original, signal);
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
