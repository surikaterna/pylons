import { url } from "node:inspector";
import type { Runtime } from "@pylons/core";
import { cancellation, candidate } from "./lifecycle.ts";
import { CONTROL_FD, type Command, counterCapability, Frames, type Reply, readCommand, readFrame, writeFrame } from "./protocol.ts";

const generations = new Map<number, { runtime: Runtime; digest: string }>();

async function stage(build: Extract<Command, { kind: "stage" }>): Promise<Reply> {
  const { epoch, digest } = build;
  const { runtime, assertSettled } = candidate(build);
  try {
    if (!(await runtime.refresh()).success || !(await runtime.startup()).success) throw new Error("startup refused");
    const revision = runtime.snapshots().find(({ state }) => state === "ready")?.generation.appliedRevision;
    if (!revision) throw new Error("startup did not apply");
    generations.set(epoch, { runtime, digest });
    return { kind: "staged", epoch, digest, revision };
  } catch {
    assertSettled();
    if (!(await runtime.shutdown()).success) throw new Error("rejected candidate cleanup failed; restart the session");
    return { kind: "stage-refused", epoch, digest };
  }
}

async function dispatch(request: Command): Promise<Reply> {
  if (request.kind === "stage") return stage(request);
  const { epoch, digest } = request;
  const generation = generations.get(epoch);
  if (generation?.digest !== digest) return { kind: "rejected", epoch, digest, reason: "generation not owned" };
  if (request.kind === "retire") {
    generations.delete(epoch);
    if (!(await generation.runtime.shutdown()).success) throw new Error("retirement cleanup failed; restart the session");
    return { kind: "retired", epoch, digest };
  }
  const result = await generation.runtime.invoke(counterCapability, request.count, {
    principal: { subjectId: "host-feed" },
    credential: { reference: "trusted-local-counter" },
    transaction: { id: `event-${request.event}` },
    cancellation,
  });
  if (!result.success || typeof result.data !== "number") return { kind: "rejected", epoch, digest, reason: "counter invocation failed" };
  return { kind: "counted", epoch, digest, event: request.event, count: result.data };
}

function write(id: number, message: Reply) {
  const frame = writeFrame(id, message);
  if (writeSync(CONTROL_FD, frame) !== frame.length) throw new Error("incomplete plugin reply");
}

async function serve() {
  const inspector = url();
  write(0, { kind: "ready", pid: process.pid, ...(inspector ? { inspector } : {}) });
  let lastId = 0;
  const frames = new Frames();
  for await (const chunk of process.stdin) {
    if (!(chunk instanceof Uint8Array)) throw new Error("invalid control input");
    for (const line of frames.push(chunk)) {
      const { id, message } = readFrame(line);
      if (id !== ++lastId) throw new Error("out-of-order plugin command");
      write(id, await dispatch(readCommand(message)));
    }
  }
  if (frames.partial()) throw new Error("truncated plugin command");
  const results = await Promise.all([...generations.values()].map(({ runtime }) => runtime.shutdown()));
  if (results.some(({ success }) => !success)) throw new Error("plugin shutdown failed");
}

await serve().catch((error: unknown) => {
  // Closing the control fd makes this terminal even if a failed resource keeps Node alive.
  console.error(error);
  process.exit(1);
});

import { writeSync } from "node:fs";
