import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, events, get, list, snapshots, waitFor } from "./demo-assert.js";

function request(origin: string, route: string, token: string, body: unknown) {
  return fetch(new URL(route, origin), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(1000),
  });
}

function command(url: string, op: string) {
  return request(url, "__demo", "demo-operator", { op, token: "a-alice", document: { title: "four" } });
}

function validation(url: string) {
  return request(url, "validate", "a-alice", { title: "four" });
}

async function witness(scratch: string, name: string) {
  const file = join(scratch, name);
  let text = "";
  const until = Date.now() + 2500;
  while (!text && Date.now() < until) {
    if (existsSync(file)) text = readFileSync(file, "utf8");
    if (!text) await Bun.sleep(5);
  }
  check(text, `managed-witness-${name}`);
  return text;
}

function absent(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return get(error, "code") === "ESRCH";
  }
}

function refused(origin: string): Promise<boolean> {
  const url = new URL(origin);
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port: Number(url.port), timeout: 1000 });
    socket.once("connect", () => socket.destroy());
    socket.once("timeout", () => socket.destroy());
    socket.once("error", (error) => resolve(get(error, "code") === "ECONNREFUSED"));
    socket.once("close", () => resolve(false));
  });
}

function lazyRequests(text: string) {
  check(
    list(JSON.parse(text)).every((entry) => typeof entry === "string" && !entry.startsWith("artifacts/") && !entry.startsWith("init/")),
    "managed-no-executable-requests",
  );
}

async function blocked(url: string, held: boolean) {
  const before = await command(url, "report");
  check(before.ok, "managed-control-available-before-ready");
  const report: unknown = await before.json();
  check(snapshots(report, "a").length === (held ? 1 : 0) && snapshots(report, "b").length === 0, "managed-actual-partial-startup");
  const response = await validation(url);
  const after = await (await command(url, "report")).json();
  console.log(JSON.stringify({ held, preReadyHttp: response.status, remote: events(after).map((entry) => entry.kind) }));
  check(response.status === 503 && get(await response.json(), "error") === "startup-not-ready", "managed-pre-ready-authenticated-validate");
  for (const op of ["publish", "validate", "pair", "invoke"]) check((await command(url, op)).status === 503, `managed-no-control-bypass-${op}`);
  check(events(report).length === 0 && events(after).length === 0, "managed-pre-ready-no-evaluation-activation-invocation");
}

async function postReady(scratch: string, url: string, output: () => string) {
  await Bun.write(join(scratch, "release"), "1");
  await waitFor(() => output().includes('"browser":'));
  lazyRequests(await witness(scratch, "before"));
  const before = await (await command(url, "report")).json();
  check(events(before).length === 0 && snapshots(before, "b").length === 2, "managed-both-scopes-certified-lazily");
  const response = await validation(url);
  check(response.status === 200 && get(await response.json(), "code") === 0, "managed-post-ready-real-validation");
  const after = await (await command(url, "report")).json();
  check(
    events(after).some((entry) => entry.kind === "invocation"),
    "managed-post-ready-real-invocation",
  );
  console.log(JSON.stringify({ postReadyHttp: response.status, invoked: true }));
}

function collect(stream: ReadableStream<Uint8Array<ArrayBuffer>>, add: (text: string) => void) {
  return stream.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream<string>({ write: add }));
}

type Mode = "release" | "held" | "receipt";
const modes: readonly Mode[] = ["release", "held", "receipt"];

async function race(mode: Mode) {
  const scratch = await mkdtemp(join(tmpdir(), "managed-startup-"));
  const preload = join(import.meta.dir, "demo-managed-race-preload.ts");
  const parent = Bun.spawn([process.execPath, "scripts/demo-run.ts", ...(mode === "release" ? [] : ["--smoke"])], {
    env: { ...process.env, BUN_OPTIONS: `--preload=${preload}`, PYLONS_TEST_MANAGED_RACE: scratch, PYLONS_TEST_MANAGED_MODE: mode },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 8000,
  });
  let childPid: number | undefined;
  let stdout = "";
  const output = collect(parent.stdout, (chunk) => {
    stdout += chunk;
  });
  const errors = new Response(parent.stderr).text();
  try {
    const fixture = await witness(scratch, "fixture");
    const child: unknown = JSON.parse(await witness(scratch, "child"));
    const pid = get(child, "pid");
    const url = get(child, "url");
    check(typeof pid === "number" && typeof url === "string", "managed-exact-child-witness");
    childPid = pid;
    check(!absent(pid) && (await fetch(new URL("trace", fixture), { signal: AbortSignal.timeout(1000) })).ok, "managed-fixture-and-child-alive-before-stop");
    if (mode !== "receipt") await witness(scratch, "held");
    check(!stdout.includes('"browser":'), "managed-no-early-stdout-ready");
    if (mode === "release") {
      await blocked(url, true);
      await postReady(scratch, url, () => stdout);
    } else {
      check((await command(url, "report")).ok, "managed-child-serving-before-interrupt");
    }
    await interrupt(mode, parent, output, errors, () => stdout, pid, url, fixture);
    if (mode !== "release") lazyRequests(await witness(scratch, "finished"));
  } finally {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill("SIGKILL");
    await parent.exited;
    await output;
    const stderr = await errors;
    if (stderr && !stderr.startsWith("demo-startup-interrupted:")) console.error(stderr.trim());
    if (childPid !== undefined && !absent(childPid)) process.kill(childPid, "SIGKILL");
    await rm(scratch, { recursive: true, force: true });
  }
}

async function interrupt(
  mode: Mode,
  parent: { kill(signal: NodeJS.Signals): void; exited: Promise<number>; readonly signalCode: string | null },
  output: Promise<void>,
  errors: Promise<string>,
  stdout: () => string,
  pid: number,
  url: string,
  fixture: string,
) {
  const signal = mode === "held" ? "SIGINT" : "SIGTERM";
  if (mode === "release") process.kill(pid, signal);
  parent.kill(signal);
  const [exit, , stderr] = await Promise.all([parent.exited, output, errors]);
  const childExited = absent(pid);
  const portsClosed = await Promise.all([refused(url), refused(fixture)]);
  const readyLogged = stdout().includes('"browser":');
  const completionLogged = stdout().includes('"completion":');
  console.log(
    JSON.stringify({ mode, signal, exit, parentSignal: parent.signalCode, childExited, portsClosed, readyLogged, completionLogged, stderr: stderr.trim() }),
  );
  check(exit === (mode === "release" ? 0 : mode === "held" ? 130 : 143) && parent.signalCode === null, "managed-bounded-handled-interrupt");
  check(childExited && portsClosed.every(Boolean), "managed-exact-pid-reaped-and-both-listeners-refuse");
  check(completionLogged, "managed-operator-cleanup-receipt");
  check(
    mode === "release" ? readyLogged && stderr === "" : !readyLogged && stderr.trim() === `demo-startup-interrupted: ${signal}`,
    "managed-operator-interrupt-status",
  );
}

export async function managedRaces(only?: string) {
  for (const mode of modes) if (!only || only === mode) await race(mode);
}

if (import.meta.main) await managedRaces(process.argv[2]);
