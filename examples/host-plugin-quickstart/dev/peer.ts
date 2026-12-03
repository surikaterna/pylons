import { sha256 } from "../mf-release.js";

const maximumBytes = 512 * 1024;
const maximumCursor = 128;
export type Build = Readonly<{ id: string; url: string; bytes: number }>;
type Publication = Readonly<{ name: string; version: string; definition: unknown; build?: Build }>;
type Change = Readonly<{ cursor: number; name: string; build: Build }>;

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function build(value: unknown): value is Build {
  return (
    record(value) && typeof value.id === "string" && sha256.test(value.id) && value.url === `/artifacts/${value.id}.js` && integer(value.bytes, 1, maximumBytes)
  );
}

function publication(value: unknown): value is Publication {
  return (
    record(value) &&
    typeof value.name === "string" &&
    typeof value.version === "string" &&
    record(value.definition) &&
    (value.build === undefined || build(value.build))
  );
}

function change(value: unknown): value is Change {
  return record(value) && typeof value.name === "string" && integer(value.cursor, 1, maximumCursor) && build(value.build);
}

export function loopbackOrigin(origin: string): string {
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin) || new URL(origin).origin !== origin) {
    throw new Error("Specify an exact IPv4 loopback origin");
  }
  return origin;
}

export function trustedPeer(origin: string) {
  loopbackOrigin(origin);
  const get = async (path: string, signal: AbortSignal) => {
    const response = await fetch(new URL(path, origin), {
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    });
    if (!response.ok) throw new Error(`Devhost HTTP ${response.status}`);
    return response;
  };
  return {
    async catalog(signal: AbortSignal) {
      const data: unknown = await readJson(await get("/catalog", signal));
      if (!record(data) || !integer(data.cursor, 0, maximumCursor) || !Array.isArray(data.plugins) || !data.plugins.every(publication)) {
        throw new Error("Invalid devhost catalog");
      }
      if (new Set(data.plugins.map(({ name }) => name)).size !== data.plugins.length) throw new Error("Duplicate devhost package name");
      return { cursor: data.cursor, plugins: data.plugins };
    },
    async changes(after: number, signal: AbortSignal) {
      const data: unknown = await readJson(await get(`/changes?after=${after}`, signal));
      if (!record(data) || !integer(data.cursor, after, maximumCursor) || !Array.isArray(data.changes) || !data.changes.every(change)) {
        throw new Error("Invalid devhost change feed");
      }
      if (data.cursor !== after + data.changes.length || data.changes.some((entry, index) => entry.cursor !== after + index + 1)) {
        throw new Error("Discontinuous devhost change feed");
      }
      return { cursor: data.cursor, changes: data.changes };
    },
    async bytes(expected: Build, signal: AbortSignal): Promise<ArrayBuffer> {
      if (!build(expected)) throw new Error("Invalid devhost artifact descriptor");
      const bytes = await readBytes(await get(expected.url, signal), expected.bytes);
      if (bytes.length !== expected.bytes) throw new Error("Truncated artifact response");
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
      if (digest !== expected.id) throw new Error("integrity-mismatch");
      signal.throwIfAborted();
      return bytes.buffer;
    },
  };
}

async function readJson(response: Response): Promise<unknown> {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readBytes(response, maximumBytes)));
}

async function readBytes(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing devhost response body");
  const bytes = new Uint8Array(limit);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, offset);
      if (value.byteLength > limit - offset) throw new Error("Oversized devhost response");
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    await reader.cancel();
  }
}
