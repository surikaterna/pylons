import { sha256 } from "../mf-release.js";

const maximumBytes = 512 * 1024;
const maximumChanges = 128;
type Artifact = Readonly<{ id: string; url: string; bytes: number }>;
export type Build = Artifact & Readonly<{ publishedAt: number }>;
type Publication = Readonly<{ name: string; version: string; definition: unknown; build?: Build }>;
type Change = Readonly<{ cursor: number; name: string; build: Artifact }>;

export class StalePeerRead extends Error {
  constructor(readonly code: "cursor-expired" | "artifact-missing") {
    super(code);
  }
}

export class InvalidPeerRead extends Error {}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

function artifact(value: unknown): value is Artifact {
  return (
    record(value) && typeof value.id === "string" && sha256.test(value.id) && value.url === `/artifacts/${value.id}.js` && integer(value.bytes, 1, maximumBytes)
  );
}

function publication(value: unknown, cursor: number): value is Publication {
  return (
    record(value) &&
    typeof value.name === "string" &&
    typeof value.version === "string" &&
    record(value.definition) &&
    (value.build === undefined || (record(value.build) && integer(value.build.publishedAt, 0, cursor) && artifact(value.build)))
  );
}

function change(value: unknown): value is Change {
  return record(value) && typeof value.name === "string" && integer(value.cursor, 1) && artifact(value.build);
}

export function loopbackOrigin(origin: string): string {
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin) || new URL(origin).origin !== origin) {
    throw new Error("Specify an exact IPv4 loopback origin");
  }
  return origin;
}

async function readChanges(response: Response, after: number) {
  if (response.status === 410) {
    const expired = await readJson(response, 410);
    if (record(expired) && Object.keys(expired).length === 1 && expired.code === "cursor-expired") throw new StalePeerRead("cursor-expired");
    throw new InvalidPeerRead("Invalid devhost cursor expiration");
  }
  const data = await readJson(response);
  if (!record(data) || !integer(data.cursor, after) || !Array.isArray(data.changes) || data.changes.length > maximumChanges || !data.changes.every(change)) {
    throw new InvalidPeerRead("Invalid devhost change feed");
  }
  if (data.cursor - after !== data.changes.length || data.changes.some((entry, index) => entry.cursor !== after + (index + 1))) {
    throw new InvalidPeerRead("Discontinuous devhost change feed");
  }
  return { cursor: data.cursor, changes: data.changes };
}

export function trustedPeer(origin: string) {
  loopbackOrigin(origin);
  const get = (path: string, signal: AbortSignal) =>
    fetch(new URL(path, origin), {
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    });
  return {
    async catalog(signal: AbortSignal) {
      const data: unknown = await readJson(await get("/catalog", signal));
      if (!record(data) || !integer(data.cursor, 0) || !Array.isArray(data.plugins) || data.plugins.length > 12) {
        throw new InvalidPeerRead("Invalid devhost catalog");
      }
      const { cursor, plugins } = data;
      if (!plugins.every((row: unknown): row is Publication => publication(row, cursor))) throw new InvalidPeerRead("Invalid devhost publication");
      if (new Set(plugins.map(({ name }) => name)).size !== plugins.length) throw new InvalidPeerRead("Duplicate devhost package name");
      return { cursor, plugins };
    },
    async changes(after: number, signal: AbortSignal) {
      if (!integer(after, 0)) throw new Error("Invalid devhost request cursor");
      return readChanges(await get(`/changes?after=${after}`, signal), after);
    },
    async bytes(expected: Build, signal: AbortSignal): Promise<ArrayBuffer> {
      if (!artifact(expected)) throw new Error("Invalid devhost artifact descriptor");
      const response = await get(expected.url, signal);
      if (response.status === 404) throw new StalePeerRead("artifact-missing");
      checkStatus(response);
      const bytes = await readBytes(response, expected.bytes);
      if (bytes.length !== expected.bytes) throw new Error("Truncated artifact response");
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
      if (digest !== expected.id) throw new Error("integrity-mismatch");
      signal.throwIfAborted();
      return bytes.buffer;
    },
  };
}

function checkStatus(response: Response) {
  if (!response.ok) throw new Error(`Devhost HTTP ${response.status}`);
}

async function readJson(response: Response, expectedStatus?: number): Promise<unknown> {
  if (response.status !== expectedStatus) checkStatus(response);
  const bytes = await readBytes(response, maximumBytes);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new InvalidPeerRead("Malformed devhost JSON");
  }
}

async function readBytes(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  if (!reader) throw new InvalidPeerRead("Missing devhost response body");
  const bytes = new Uint8Array(limit);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, offset);
      if (value.byteLength > limit - offset) throw new InvalidPeerRead("Oversized devhost response");
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    await reader.cancel();
  }
}
