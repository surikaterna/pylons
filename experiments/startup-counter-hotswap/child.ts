import { closeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CONTROL_FD, type Command, checkReply, Frames, type Reply, readFrame, readReply, writeFrame } from "./protocol.ts";

export const DEBUG_BUDGET = 30_000;

function spawn(node: string, debug: boolean) {
  const env = { ...process.env, NODE_OPTIONS: "" };
  const version = Bun.spawnSync([node, "--version"], { env, timeout: 3000 });
  if (!version.success || version.stdout.toString().trim() !== "v26.13.0") throw new Error("set PYLONS_INSPECTOR_NODE to installed Node 26.13.0");
  const args = debug ? ["--inspect=127.0.0.1:0"] : [];
  return Bun.spawn([node, ...args, "--enable-source-maps", fileURLToPath(new URL("./plugin.ts", import.meta.url))], {
    stdio: ["pipe", "inherit", "inherit", "socket-fd"],
    env,
  });
}

async function receive(fd: number, control: ReturnType<typeof exchange>) {
  const reader = Bun.file(fd).stream().getReader();
  const frames = new Frames();
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      if (!control.waiting()) throw new Error("unsolicited control data");
      for (const line of frames.push(chunk.value)) control.accept(line);
      if (frames.partial() && !control.waiting()) throw new Error("unsolicited control data");
    }
    control.fail(frames.partial() ? "truncated control frame" : "plugin control channel closed");
  } catch (error) {
    control.fail(error);
  } finally {
    reader.releaseLock();
    closeSync(fd);
  }
}

function exchange(stop: () => void, budget: number) {
  let id = 0;
  let failure: Error | undefined;
  let pending: ReturnType<typeof Promise.withResolvers<Reply>> | undefined;
  function fail(error: unknown) {
    if (failure) return;
    failure = new Error(`plugin control stopped; restart the session: ${String(error)}`);
    pending?.reject(failure);
    stop();
  }
  function accept(line: string) {
    if (failure) return;
    const frame = readFrame(line);
    if (!pending || frame.id !== id) throw new Error("unexpected control reply ID");
    const reply = readReply(frame.message);
    pending.resolve(reply);
    pending = undefined;
  }
  async function wait(send?: (id: number) => void) {
    if (failure) throw failure;
    if (pending) throw new Error("concurrent plugin commands");
    const deferred = Promise.withResolvers<Reply>();
    pending = deferred;
    const timer = setTimeout(() => fail("reply/debug budget exceeded"), budget);
    try {
      if (send) send(++id);
      const reply = await deferred.promise;
      if (failure) throw failure;
      return reply;
    } finally {
      clearTimeout(timer);
    }
  }
  return { accept, fail, wait, waiting: () => pending !== undefined };
}

function connect(child: ReturnType<typeof spawn>, budget: number, signal?: AbortSignal) {
  const control = exchange(() => child.kill("SIGKILL"), budget);
  const abort = () => control.fail("startup canceled");
  signal?.addEventListener("abort", abort, { once: true });
  const fd = child.stdio[CONTROL_FD];
  const drained = typeof fd === "number" ? receive(fd, control) : Promise.resolve(control.fail("missing control fd"));
  const reaped = child.exited.then(async () => {
    signal?.removeEventListener("abort", abort);
    await drained;
  });
  async function stop(error: unknown) {
    control.fail(error);
    await reaped;
  }
  async function close() {
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    try {
      child.stdin.end();
      await reaped;
    } finally {
      clearTimeout(timer);
    }
  }
  async function send(message: Command) {
    try {
      const reply = await control.wait((id) => {
        child.stdin.write(writeFrame(id, message));
        void Promise.resolve(child.stdin.flush()).catch(control.fail);
      });
      checkReply(message, reply);
      return reply;
    } catch (error) {
      await stop(error);
      throw error;
    }
  }
  return { close, stop, send, ready: () => control.wait() };
}

export async function startChild(node: string, debug: boolean, budget: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const child = spawn(node, debug);
  const { close, stop, send, ready: handshake } = connect(child, budget, signal);
  try {
    const ready = await handshake();
    if (ready.kind !== "ready" || ready.pid !== child.pid) throw new Error("invalid plugin handshake");
    if (debug ? !ready.inspector?.startsWith("ws://127.0.0.1:") : ready.inspector !== undefined) throw new Error("unexpected inspector endpoint");
    return { ready, exited: child.exited, close, stop, send };
  } catch (error) {
    await stop(error);
    throw error;
  }
}
