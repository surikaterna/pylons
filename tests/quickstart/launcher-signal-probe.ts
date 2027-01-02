import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loopbackOrigin } from "../../examples/host-plugin-quickstart/dev/peer.js";
import { until } from "../../packages/dev/test/harness.js";

const launcher = join(import.meta.dir, "../../examples/host-plugin-quickstart/dev/run.ts");
const preload = join(import.meta.dir, "hold-producer-ready.ts");
type SignalCase = `${"direct" | "group"}-${"SIGINT" | "SIGTERM"}` | "repeat-SIGTERM";
export type Scenario = SignalCase | "forced-failure";
export const signalCases: readonly SignalCase[] = ["direct-SIGINT", "direct-SIGTERM", "group-SIGINT", "group-SIGTERM", "repeat-SIGTERM"];

export async function report(directory: string, name: string) {
  const path = join(directory, name);
  await until(() => Bun.file(path).exists());
  return (await Bun.file(path).text()).split("\n");
}

export function scratchPath(path: string | undefined) {
  assert(path);
  assert.match(path, /^\/tmp\/opencode\/pylons-title-dev\.[A-Za-z0-9]{6}$/);
  return path;
}

export async function refused(origin: string) {
  await assert.rejects(fetch(origin, { signal: AbortSignal.timeout(1000) }), { code: "ConnectionRefused" });
}

export function workerOrigin(startup: string | undefined) {
  const producer: unknown = JSON.parse(startup ?? "");
  assert(producer && typeof producer === "object" && "url" in producer && typeof producer.url === "string");
  return loopbackOrigin(producer.url);
}

function pid(value: string | undefined) {
  const number = Number(value);
  assert(Number.isSafeInteger(number) && number > 1);
  return number;
}

async function member(owned: number, parent: number, group: number) {
  const stat = await Bun.file(`/proc/${owned}/stat`).text();
  const [state, ppid, pgid, sid] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  assert.notEqual(state, "Z");
  assert.deepEqual([ppid, pgid, sid].map(Number), [parent, group, group]);
}

async function interrupt(child: Bun.Subprocess, watcher: number, directory: string, scenario: Scenario) {
  const signal = scenario.endsWith("SIGINT") ? "SIGINT" : "SIGTERM";
  if (scenario.startsWith("group-")) process.kill(-child.pid, signal);
  else child.kill(signal);
  if (scenario === "repeat-SIGTERM") {
    // The first forwarded TERM reached the worker, which is held until we release it.
    await report(directory, "term-1");
    await member(child.pid, process.pid, child.pid);
    process.kill(-child.pid, "SIGTERM");
    await report(directory, "term-2");
    await member(watcher, child.pid, child.pid);
    await writeFile(join(directory, "release-worker"), "");
  }
}

async function probe(directory: string, scenario: Scenario) {
  // Only signal a group from the fixture's own PID namespace. Its init's
  // exit also contains failures, without using any stale PID/PGID as a target.
  assert.equal(process.pid, 1);
  const child = Bun.spawn([process.execPath, launcher], {
    detached: true,
    env: { ...process.env, BUN_OPTIONS: `--preload ${preload}`, PYLONS_TEST_LAUNCHER_REPORT: directory, PYLONS_TEST_SCENARIO: scenario },
    stderr: "inherit",
    stdout: "pipe",
  });
  const [watcherPid, root, editorOrigin] = await report(directory, "producer");
  const [workerPid, startup] = await report(directory, "worker");
  const scratch = scratchPath(root);
  const editor = loopbackOrigin(editorOrigin ?? "");
  const origin = workerOrigin(startup);
  const watcher = pid(watcherPid);
  const worker = pid(workerPid);
  await member(child.pid, process.pid, child.pid);
  await member(watcher, child.pid, child.pid);
  await member(worker, watcher, child.pid);
  await access(join(scratch, "author/title-case/convertTitle.ts"));
  assert.equal((await fetch(`${editor}/dev/config`, { signal: AbortSignal.timeout(1000) })).status, 404);
  assert.equal((await fetch(`${origin}/catalog`, { signal: AbortSignal.timeout(1000) })).status, 200);
  if (scenario === "forced-failure") assert.fail("Forced fixture failure with both sockets listening");
  await interrupt(child, watcher, directory, scenario);
  assert.equal(await child.exited, 0);
  for (const owned of [watcher, worker]) assert.throws(() => process.kill(owned, 0), /ESRCH/);
  assert.equal(await new Response(child.stdout).text(), "");
  await assert.rejects(access(scratch), { code: "ENOENT" });
  await Promise.all([refused(editor), refused(origin)]);
}

if (import.meta.main) {
  const [, , directory, argument] = process.argv;
  const scenario = argument === "forced-failure" ? argument : signalCases.find((candidate) => candidate === argument);
  assert(directory && scenario);
  try {
    await probe(directory, scenario);
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}
