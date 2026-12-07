export const counterCapability = { capabilityId: "startup-counter", contractVersion: "1" };
export const CONTROL_FD = 3;
const MAX_FRAME = 16_384;

export interface Identity {
  epoch: number;
  digest: string;
}

export type Command =
  | ({ kind: "stage"; artifact: string } & Identity)
  | ({ kind: "retire" } & Identity)
  | ({ kind: "event"; event: number; count: number } & Identity);

export type Reply =
  | { kind: "ready"; pid: number; inspector?: string }
  | ({ kind: "staged"; revision: string } & Identity)
  | ({ kind: "retired" } & Identity)
  | ({ kind: "counted"; event: number; count: number } & Identity)
  | ({ kind: "stage-refused" } & Identity)
  | ({ kind: "rejected"; reason: string } & Identity);

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function whole(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}

function identity(value: Record<string, unknown>): Identity {
  const { epoch, digest } = value;
  if (!whole(epoch, 1) || typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) throw new Error("invalid build identity");
  return { epoch, digest };
}

export function writeFrame(id: number, message: Command | Reply) {
  const buffer = Buffer.from(`${JSON.stringify({ id, message })}\n`);
  if (buffer.length > MAX_FRAME) throw new Error("oversized control frame");
  return buffer;
}

export class Frames {
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private rest = Buffer.alloc(0);

  push(chunk: Uint8Array) {
    const lines: string[] = [];
    this.rest = Buffer.concat([this.rest, chunk]);
    for (let end = this.rest.indexOf(10); end !== -1; end = this.rest.indexOf(10)) {
      if (end >= MAX_FRAME) throw new Error("oversized control frame");
      lines.push(this.decoder.decode(this.rest.subarray(0, end)));
      this.rest = this.rest.subarray(end + 1);
    }
    if (this.rest.length >= MAX_FRAME) throw new Error("oversized control frame");
    return lines;
  }

  partial() {
    return this.rest.length !== 0;
  }
}

export function readFrame(line: string) {
  const value: unknown = JSON.parse(line);
  if (!record(value) || !whole(value.id, 0)) throw new Error("invalid control frame");
  return { id: value.id, message: value.message };
}

export function readCommand(value: unknown): Command {
  if (!record(value)) throw new Error("invalid plugin command");
  const { kind, artifact, event, count } = value;
  const build = identity(value);
  if (kind === "stage" && typeof artifact === "string") return { kind, ...build, artifact };
  if (kind === "retire") return { kind, ...build };
  if (kind === "event" && whole(event, 1) && whole(count, 0)) return { kind, ...build, event, count };
  throw new Error("invalid plugin command");
}

export function readReply(value: unknown): Reply {
  if (!record(value)) throw new Error("invalid plugin reply");
  const { kind, pid, inspector, reason, revision, event, count } = value;
  if (kind === "ready" && whole(pid, 1) && (inspector === undefined || (typeof inspector === "string" && inspector.length > 0))) {
    return { kind, pid, ...(inspector === undefined ? {} : { inspector }) };
  }
  const build = identity(value);
  if (kind === "rejected" && typeof reason === "string" && reason.length > 0) return { kind, ...build, reason };
  if (kind === "stage-refused") return { kind, ...build };
  if (kind === "staged" && typeof revision === "string" && revision.length > 0) return { kind, ...build, revision };
  if (kind === "retired") return { kind, ...build };
  if (kind === "counted" && whole(event, 1) && whole(count, 0)) return { kind, ...build, event, count };
  throw new Error("invalid plugin reply");
}

export function checkReply(command: Command, reply: Reply) {
  if (reply.kind === "ready" || !sameBuild(command, reply)) throw new Error("reply build does not match pending command");
  if (reply.kind === "rejected") return;
  if (command.kind === "stage" && (reply.kind === "staged" || reply.kind === "stage-refused")) return;
  if (command.kind === "retire" && reply.kind === "retired") return;
  if (command.kind === "event" && reply.kind === "counted" && reply.event === command.event && reply.count === command.count + 1) return;
  throw new Error("reply does not match pending command");
}

export function sameBuild(left: Identity, right: Identity) {
  return left.epoch === right.epoch && left.digest === right.digest;
}
