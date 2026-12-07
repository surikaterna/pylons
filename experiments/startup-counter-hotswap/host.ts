import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "./build.ts";
import { DEBUG_BUDGET, startChild } from "./child.ts";
import type { Identity } from "./protocol.ts";

type Child = Awaited<ReturnType<typeof startChild>>;
type Active = Identity & { artifact: string; revision: string };
export type Notice = ({ kind: "activated"; retired?: Identity } & Active) | { kind: "save-rejected"; reason: string };

class Routing {
  private active?: Active;
  private epoch = 0;
  private lastSource?: string;
  private count = 0;
  private lastEvent = 0;

  constructor(
    private readonly child: Child,
    private readonly source: string,
    private readonly scratch: string,
    private readonly notice: (message: Notice) => void,
  ) {}

  snapshot() {
    return { active: this.active && { ...this.active }, count: this.count, lastEvent: this.lastEvent };
  }

  async reconcile() {
    const source = await readFile(this.source, "utf8").catch(() => undefined);
    if (source === undefined || source === this.lastSource) return;
    const next = await this.stage(source);
    if (next && (await readFile(this.source, "utf8").catch(() => undefined)) !== source) {
      // The discarded candidate may be restored while its cleanup is still running.
      await this.retire(next);
      return;
    }
    this.lastSource = source;
    if (!next) return;
    const retired = this.active;
    if (retired) await this.retire(retired);
    this.active = next;
    this.notice({ kind: "activated", ...next, ...(retired ? { retired: { epoch: retired.epoch, digest: retired.digest } } : {}) });
  }

  private async stage(source: string): Promise<Active | undefined> {
    const artifact = await build(source, this.source, this.scratch).catch((error: unknown) => {
      this.notice({ kind: "save-rejected", reason: String(error) });
      return undefined;
    });
    if (!artifact) return;
    const id = { epoch: ++this.epoch, ...artifact };
    const reply = await this.child.send({ kind: "stage", ...id });
    if (reply.kind === "stage-refused") {
      this.notice({ kind: "save-rejected", reason: "startup refused" });
      return;
    }
    if (reply.kind !== "staged") throw new Error("invalid stage receipt");
    return { ...id, revision: reply.revision };
  }

  private async retire(build: Identity) {
    const reply = await this.child.send({ kind: "retire", epoch: build.epoch, digest: build.digest });
    if (reply.kind !== "retired") throw new Error("failed to retire old generation");
  }

  checkEvent(event: number) {
    if (event !== this.lastEvent + 1) throw new Error("out-of-order or duplicate event");
  }

  async event(event: number, stopped: () => boolean) {
    const active = this.active;
    if (!active) throw new Error("no started counter");
    const reply = await this.child.send({ kind: "event", epoch: active.epoch, digest: active.digest, event, count: this.count });
    if (stopped()) throw new Error("host stopped before committing the event");
    if (reply.kind !== "counted") throw new Error("counter result not owned by this event");
    // The provider calculates an answer. Only this serialized host feed can commit it.
    this.count = reply.count;
    this.lastEvent = event;
    return reply;
  }
}

function serialized() {
  let tail = Promise.resolve();
  return {
    run<T>(work: () => Promise<T>) {
      const current = tail.then(work);
      tail = current.then(
        () => undefined,
        () => undefined,
      );
      return current;
    },
    drain: () => tail,
  };
}

interface HostOptions {
  source: string;
  node: string;
  debug?: boolean;
  budget?: number;
  signal?: AbortSignal;
  notice(message: Notice): void;
}

function watch(scan: () => Promise<void>) {
  let nextPoll = Promise.withResolvers<void>();
  let polling = false;
  const timer = setInterval(() => {
    if (polling) return;
    polling = true;
    const observed = nextPoll;
    nextPoll = Promise.withResolvers<void>();
    void scan().finally(() => {
      polling = false;
      observed.resolve();
    });
  }, 50);
  return {
    next: () => nextPoll.promise,
    close() {
      clearInterval(timer);
      nextPoll.resolve();
    },
  };
}

function deliver(
  queue: ReturnType<typeof serialized>,
  watcher: ReturnType<typeof watch>,
  routing: Routing,
  stopped: () => boolean,
  halt: (error: unknown) => Promise<void>,
) {
  return async (id: number) => {
    // An event waits for an independent scan that began after its arrival; it never triggers a build.
    await watcher.next();
    return queue.run(async () => {
      if (stopped()) throw new Error("host stopped");
      routing.checkEvent(id);
      try {
        return await routing.event(id, stopped);
      } catch (error) {
        await halt(error);
        throw error;
      }
    });
  };
}

function serve(child: Child, routing: Routing, scratch: string, notice: HostOptions["notice"]) {
  const queue = serialized();
  let stopped: Promise<void> | undefined;
  const watcher = watch(() =>
    queue.run(async () => {
      if (stopped) return;
      try {
        await routing.reconcile();
      } catch (error) {
        await halt(error);
        notice({ kind: "save-rejected", reason: `session stopped; restart: ${String(error)}` });
      }
    }),
  );
  function close(reap: Promise<void> = stopped ?? child.close()) {
    watcher.close();
    stopped ??= reap.finally(async () => {
      await queue.drain();
      await rm(scratch, { recursive: true, force: true });
    });
    return stopped;
  }
  function halt(error: unknown) {
    const killed = child.stop(error);
    // The close promise drains this queue; only wait for the child inside it.
    void close(killed);
    return killed;
  }
  void child.exited.then(() => close());
  return {
    child: child.ready,
    exited: child.exited,
    close: () => close(),
    snapshot: () => routing.snapshot(),
    event: deliver(queue, watcher, routing, () => stopped !== undefined, halt),
  };
}

export async function startHost(options: HostOptions) {
  options.signal?.throwIfAborted();
  const scratch = await mkdtemp(join(tmpdir(), "pylons-counter-"));
  let child: Child | undefined;
  try {
    child = await startChild(options.node, options.debug ?? false, options.budget ?? DEBUG_BUDGET, options.signal);
    const routing = new Routing(child, resolve(options.source), scratch, options.notice);
    await routing.reconcile();
    options.signal?.throwIfAborted();
    if (!routing.snapshot().active) throw new Error("initial counter did not start");
    return serve(child, routing, scratch, options.notice);
  } catch (error) {
    try {
      await child?.close();
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    options.signal?.throwIfAborted();
    throw error;
  }
}
