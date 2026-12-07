import assert from "node:assert/strict";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { bind, connect, inspectCount, originalBreakpoint } from "./debug.ts";
import { type Notice, startHost } from "./host.ts";
import { sameBuild } from "./protocol.ts";

type Host = Awaited<ReturnType<typeof startHost>>;
type Active = Extract<Notice, { kind: "activated" }>;

async function save(path: string, source: string) {
  await writeFile(`${path}.save`, source);
  await rename(`${path}.save`, path);
}

function notices() {
  const entries: Notice[] = [];
  return {
    append: (notice: Notice) => {
      entries.push(notice);
      console.log(JSON.stringify(notice));
    },
    async waitFor(index: number) {
      for (let attempt = 0; attempt < 150; attempt++) {
        const entry = entries[index];
        if (entry) return entry;
        await Bun.sleep(20);
      }
      throw new Error(`watcher did not publish notice ${index}`);
    },
  };
}

async function checkEvent(host: Host, event: number, generation: Active) {
  const response = await host.event(event);
  assert(sameBuild(response, generation));
  assert.equal(response.event, event);
  assert.equal(response.count, event);
  console.log(JSON.stringify(response));
}

async function pausedEvent(host: Host, generation: Active, source: string, edited: string) {
  const js = await readFile(generation.artifact, "utf8");
  const point = originalBreakpoint(js, source, edited);
  assert(host.child.inspector);
  const debug = await connect(host.child.inspector);
  try {
    const breakpoint = await bind(debug, js, pathToFileURL(generation.artifact).href, point);
    const paused = debug.paused();
    const event4 = checkEvent(host, 4, generation);
    // Both operations are observed even if either half of the proof fails first.
    void event4.catch(() => undefined);
    const { count, column } = await inspectCount(debug, await paused, breakpoint, point);
    assert.equal(count, 3);
    assert.equal(host.snapshot().lastEvent, 3);
    assert.equal(host.snapshot().count, 3);
    console.log(
      JSON.stringify({
        kind: "breakpoint",
        hostPid: process.pid,
        pluginPid: host.child.pid,
        original: `${point.source}:${point.line + 1}:${column + 1}`,
        count,
      }),
    );
    await save(source, edited.replace("1 + count", "1 +"));
    await debug.send("Debugger.removeBreakpoint", { breakpointId: breakpoint.id });
    await debug.send("Debugger.resume");
    await event4;
  } finally {
    debug.close();
  }
}

async function proof(host: Host, log: ReturnType<typeof notices>, source: string, original: string) {
  const first = await log.waitFor(0);
  assert(first.kind === "activated");
  for (const event of [1, 2, 3]) await checkEvent(host, event, first);
  const edited = original.replace("const next = count + 1;", "const next: number = 1 + count;");
  assert.notEqual(edited, original);
  await save(source, edited);
  const second = await log.waitFor(1);
  assert(second.kind === "activated");
  assert(second.retired && sameBuild(second.retired, first));
  assert.notEqual(second.digest, first.digest);
  assert.notEqual(second.revision, first.revision);
  assert.equal(host.snapshot().lastEvent, 3);
  await pausedEvent(host, second, source, edited);
  const failed = await log.waitFor(2);
  assert(failed.kind === "save-rejected" && failed.reason.includes("Expression expected"));
  await assert.rejects(host.event(4), /duplicate/);
  await checkEvent(host, 5, second);
  assert.equal(host.snapshot().count, 5);
  await save(source, edited.replace("const registration =", "throw new Error('test activation failed');\n      const registration ="));
  const refused = await log.waitFor(3);
  assert(refused.kind === "save-rejected" && refused.reason.includes("startup refused"));
  assert.deepEqual(host.snapshot().active, { epoch: second.epoch, digest: second.digest, artifact: second.artifact, revision: second.revision });
  await save(source, original);
  const [delivered, restored] = await Promise.all([host.event(6), log.waitFor(4)]);
  assert(restored.kind === "activated" && restored.retired && sameBuild(restored.retired, second));
  assert.equal(restored.digest, first.digest);
  assert(restored.epoch > second.epoch && sameBuild(delivered, restored));
  assert.equal(delivered.count, 6);
  console.log(JSON.stringify(delivered));
}

async function proveTimeout(node: string, source: string, original: string) {
  await save(source, original);
  const host = await startHost({ source, node, notice: () => undefined, debug: true, budget: 2000 });
  try {
    const active = host.snapshot().active;
    assert(active && host.child.inspector);
    const js = await readFile(active.artifact, "utf8");
    const debug = await connect(host.child.inspector);
    try {
      await bind(debug, js, pathToFileURL(active.artifact).href, originalBreakpoint(js, source, original));
      const paused = debug.paused();
      const refused = assert.rejects(host.event(1), /reply\/debug budget exceeded/);
      void refused.catch(() => undefined);
      await paused;
      await refused;
      assert.equal(host.snapshot().count, 0);
      assert.notEqual(await host.exited, 0);
    } finally {
      debug.close();
    }
    console.log(JSON.stringify({ kind: "timed-out-child-exited", pid: host.child.pid, count: host.snapshot().count }));
  } finally {
    await host.close();
  }
}

const node = process.env.PYLONS_INSPECTOR_NODE;
assert(node, "set PYLONS_INSPECTOR_NODE to installed Node 26.13.0");
const scratch = await mkdtemp(join(tmpdir(), "pylons-counter-proof-"));
try {
  const source = join(scratch, "handler.ts");
  const original = await readFile(new URL("./handler.ts", import.meta.url), "utf8");
  await save(source, original);
  const log = notices();
  const host = await startHost({ source, node, notice: log.append, debug: true, budget: 6500 });
  console.log(JSON.stringify({ ...host.child, kind: "feed", hostPid: process.pid }));
  try {
    await proof(host, log, source, original);
  } finally {
    await host.close();
    assert.equal(await host.exited, 0);
    console.log(JSON.stringify({ kind: "child-exited", pid: host.child.pid, code: 0 }));
  }
  await proveTimeout(node, source, original);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
