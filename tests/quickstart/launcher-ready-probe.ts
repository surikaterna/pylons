import assert from "node:assert/strict";
import { renameSync, writeFileSync } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { loopbackOrigin } from "../../examples/host-plugin-quickstart/dev/peer.js";
import { until } from "../../packages/dev/test/harness.js";
import { refused, report, scratchPath, workerOrigin } from "./launcher-signal-probe.js";

const launcher = join(import.meta.dir, "../../examples/host-plugin-quickstart/dev/run.ts");
const dev = join(import.meta.dir, "../../packages/dev");
export const readyCases = ["watcher-SIGTERM", "worker-SIGTERM", "operator-SIGINT"] as const;
export type ReadyCase = (typeof readyCases)[number];

function publish(directory: string, name: string, text: string) {
  const path = join(directory, name);
  writeFileSync(`${path}.next`, text);
  renameSync(`${path}.next`, path);
}

function observe(directory: string) {
  if (Bun.main === join(dev, "quickstart/cli.ts")) {
    const [, , rootFlag, root, originFlag, origin] = process.argv;
    assert(rootFlag === "--root" && root && originFlag === "--origin" && origin);
    publish(directory, "producer", `${process.pid}\n${root}\n${origin}`);
  }
  if (Bun.main === join(dev, "src/serve.ts")) {
    const log = console.log;
    console.log = (startup: string) => {
      console.log = log;
      publish(directory, "worker", `${process.pid}\n${startup}`);
      log(startup);
    };
  }
}

async function ownedPid(value: string | undefined, parent: number) {
  const pid = Number(value);
  assert(Number.isSafeInteger(pid) && pid > 1);
  const stat = await Bun.file(`/proc/${pid}/stat`).text();
  const [state, ppid] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  assert.equal(Number(ppid), parent);
  assert.notEqual(state, "Z");
  return pid;
}

function verifyShutdown(scenario: ReadyCase, status: number, diagnostics: string) {
  if (scenario === "operator-SIGINT") {
    assert.equal(status, 0, diagnostics);
    assert.equal(diagnostics, "");
    return;
  }
  assert.equal(status, 1, diagnostics || "Launcher reported success after unexpected producer shutdown");
  const code = scenario === "watcher-SIGTERM" ? 0 : 1;
  const summary = `Devhost exited unexpectedly after startup (exit status ${code})`;
  assert.equal(diagnostics.trimEnd().split("\n").at(-1), summary);
}

async function probe(directory: string, scenario: ReadyCase) {
  assert.equal(process.pid, 1);
  const child = Bun.spawn([process.execPath, launcher], {
    env: { ...process.env, BUN_OPTIONS: `--preload ${import.meta.path}`, PYLONS_TEST_LAUNCHER_READY: directory },
    stderr: "pipe",
    stdout: "pipe",
  });
  const stderr = new Response(child.stderr).text();
  const stdout = new Response(child.stdout).text();
  const [watcherPid, root, editorOrigin] = await report(directory, "producer");
  const [workerPid, startup] = await report(directory, "worker");
  const scratch = scratchPath(root);
  const editor = loopbackOrigin(editorOrigin ?? "");
  const origin = workerOrigin(startup);
  // The actual editor attaches its producer before publishing the startup block.
  await until(async () => (await fetch(`${editor}/dev/config`, { signal: AbortSignal.timeout(1000) })).ok);
  const watcher = await ownedPid(watcherPid, child.pid);
  const worker = await ownedPid(workerPid, watcher);
  assert.equal((await fetch(`${origin}/catalog`, { signal: AbortSignal.timeout(1000) })).status, 200);
  if (scenario === "operator-SIGINT") child.kill("SIGINT");
  else process.kill(scenario === "watcher-SIGTERM" ? watcher : worker, "SIGTERM");
  const [status, diagnostics, output] = await Promise.all([child.exited, stderr, stdout]);
  for (const owned of [watcher, worker]) assert.throws(() => process.kill(owned, 0), /ESRCH/);
  await assert.rejects(access(scratch), { code: "ENOENT" });
  await Promise.all([refused(editor), refused(origin)]);
  assert.equal(output, `Title editor: ${editor}/\nDevhost: ${origin}\nEdit: ${join(scratch, "author/title-case/convertTitle.ts")}\n`);
  verifyShutdown(scenario, status, diagnostics);
}

if (import.meta.main) {
  const [, , directory, argument] = process.argv;
  const scenario = readyCases.find((candidate) => candidate === argument);
  assert(directory && scenario);
  try {
    await probe(directory, scenario);
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
} else if (process.env.PYLONS_TEST_LAUNCHER_READY) {
  observe(process.env.PYLONS_TEST_LAUNCHER_READY);
}
