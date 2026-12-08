import { test } from "bun:test";
import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { loopbackOrigin } from "../../examples/host-plugin-quickstart/dev/peer.js";
import { launchEditor } from "../../examples/host-plugin-quickstart/dev/run.js";
import { type ReadyCase, readyCases } from "./launcher-ready-probe.js";
import { refused, report, type Scenario, scratchPath, signalCases, workerOrigin } from "./launcher-signal-probe.js";

function readyCase(scenario: Scenario | ReadyCase): scenario is ReadyCase {
  return readyCases.some((candidate) => candidate === scenario);
}

function contained(directory: string, scenario: Scenario | ReadyCase) {
  const probe = join(import.meta.dir, readyCase(scenario) ? "launcher-ready-probe.ts" : "launcher-signal-probe.ts");
  return Bun.spawn(
    ["unshare", "--user", "--map-root-user", "--pid", "--fork", "--kill-child", "--mount-proc", "--", process.execPath, probe, directory, scenario],
    { stdout: "ignore", stderr: "pipe" },
  );
}

async function exercise(scenario: Scenario | ReadyCase) {
  const directory = await mkdtemp(readyCase(scenario) ? "/var/tmp/pylons-launcher-ready." : "/tmp/opencode/pylons-launcher-test.");
  try {
    const child = contained(directory, scenario);
    // Killing the owned unshare handle kills the namespace init and its descendants.
    const watchdog = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, 8500);
    try {
      const [code, diagnostics] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      if (scenario !== "forced-failure") {
        assert.equal(code, 0, diagnostics);
        return;
      }
      assert.equal(code, 1, diagnostics);
      assert.match(diagnostics, /Forced fixture failure with both sockets listening/);
      const [, , editor] = await report(directory, "producer");
      const [, startup] = await report(directory, "worker");
      await Promise.all([refused(loopbackOrigin(editor ?? "")), refused(workerOrigin(startup))]);
    } finally {
      clearTimeout(watchdog);
      if (await Bun.file(join(directory, "producer")).exists()) {
        const [, root] = await report(directory, "producer");
        await rm(scratchPath(root), { recursive: true, force: true });
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

for (const scenario of signalCases) {
  test(`real CLI reaps its children and retires ports and scratch before ready: ${scenario}`, () => exercise(scenario), 15_000);
}

for (const scenario of readyCases) {
  test(`real CLI reports the stop outcome and tears down after ready: ${scenario}`, () => exercise(scenario), 15_000);
}

test("fixture failure contains only the owned launcher tree", async () => {
  const sentinel = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { detached: true });
  try {
    await exercise("forced-failure");
    assert.equal(sentinel.exitCode, null);
    assert.equal(sentinel.signalCode, null);
  } finally {
    if (sentinel.exitCode === null && sentinel.signalCode === null) sentinel.kill();
    await sentinel.exited;
  }
}, 15_000);

test("launch cleans up a producer acquired after abort", async () => {
  const scope = new AbortController();
  const started = Promise.withResolvers<{ root: string; origin: string }>();
  const finish = Promise.withResolvers<void>();
  let closed = 0;
  const app = launchEditor(async (root, origin) => {
    started.resolve({ root, origin });
    await finish.promise;
    return {
      origin,
      exited: Promise.resolve(0),
      close: async () => {
        closed++;
        await access(root);
      },
    };
  }, scope.signal);
  const { root, origin } = await Promise.race([started.promise, app.then(() => assert.fail("Unexpected editor startup"))]);
  scope.abort();
  finish.resolve();
  await assert.rejects(app, (error) => error === scope.signal.reason);
  assert.equal(closed, 1);
  await assert.rejects(access(root), { code: "ENOENT" });
  await refused(origin);
});

test("launch reports producer startup errors and releases scratch and the editor port", async () => {
  const failure = new Error("test producer startup failure");
  let owned: { root: string; origin: string } | undefined;
  await assert.rejects(
    launchEditor(async (root, origin) => {
      owned = { root, origin };
      throw failure;
    }),
    (error) => error === failure,
  );
  assert(owned);
  await assert.rejects(access(owned.root), { code: "ENOENT" });
  await refused(owned.origin);
});
