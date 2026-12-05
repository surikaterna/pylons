import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { fields, rows, text, unique } from "./catalog-fields.js";
import { metadataFileBytes } from "./grant.js";
import { limits } from "./mf-release.js";
import { composeCatalog } from "./operator-catalog.js";

const validationOrigin = "http://127.0.0.1:65535";

async function readFile(path: string, maximumBytes: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    signal?.throwIfAborted();
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maximumBytes) throw new Error(`Not a bounded regular install file: ${path}`);
    const buffer = new Uint8Array(maximumBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maximumBytes || length !== stat.size) throw new Error(`Invalid install file size: ${path}`);
    return buffer.subarray(0, length);
  } finally {
    await file.close();
  }
}

async function readJson(path: string, signal?: AbortSignal): Promise<unknown> {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path, metadataFileBytes, signal)));
}

async function installDirectory(root: string, name: string) {
  const path = join(root, name);
  if (!(await lstat(path)).isDirectory()) throw new Error(`Not an install directory: ${name}`);
  return path;
}

async function installedPackages(root: string, signal?: AbortSignal) {
  const manifest = fields(await readJson(join(root, "installed.json"), signal), ["schemaVersion", "declarations"]);
  if (manifest.schemaVersion !== 1) throw new Error("Unsupported install catalog version");
  const names = rows(manifest.declarations, "declarations").map((name) => text(name, "declaration filename", /^[A-Za-z0-9_-]{1,128}\.package\.json$/));
  unique(names, "installed declaration filename");
  const directory = await installDirectory(root, "declarations");
  return Promise.all(names.map((name) => readJson(join(directory, name), signal)));
}

async function readCatalog(root: string, signal?: AbortSignal) {
  const [packages, operator] = await Promise.all([installedPackages(root, signal), readJson(join(root, "operator.json"), signal)]);
  signal?.throwIfAborted();
  const payload = { packages, operator };
  // The longest loopback origin also bounds loader metadata size.
  const { mappings } = await composeCatalog(validationOrigin, payload);
  signal?.throwIfAborted();
  return { payload, mappings };
}

interface VerifiedArtifact {
  readonly digest: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

function artifactRegistry(directory: string) {
  const verified = new Map<string, VerifiedArtifact>();
  const assertRoute = (route: string, digest: string) => {
    const prior = verified.get(route);
    if (prior && prior.digest !== digest) throw new Error(`Cannot replace a served artifact route: ${route}`);
    return prior;
  };
  return {
    bytes: (route: string) => verified.get(route)?.bytes,
    async check(route: string, digest: string, signal?: AbortSignal): Promise<VerifiedArtifact> {
      const prior = assertRoute(route, digest);
      if (prior) return prior;
      const bytes = await readFile(join(directory, route.slice("/artifacts/".length)), limits.maximumBytes, signal);
      if (new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== digest) throw new Error(`Unapproved remote script: ${route}`);
      return { bytes, digest };
    },
    publish(entries: readonly (readonly [string, VerifiedArtifact])[]) {
      // Recheck synchronously because another catalog request may have verified competing routes.
      for (const [route, { digest }] of entries) assertRoute(route, digest);
      if (new Set([...verified.keys(), ...entries.map(([route]) => route)]).size > limits.maximumReservations) {
        throw new Error("Too many immutable artifact routes");
      }
      for (const [route, entry] of entries) verified.set(route, entry);
    },
  };
}

export async function readInstall(directory: string) {
  const root = await realpath(directory);
  const artifacts = artifactRegistry(await installDirectory(root, "artifacts"));
  async function checkedCatalog(signal?: AbortSignal) {
    const { payload, mappings } = await readCatalog(root, signal);
    const entries = await Promise.all(
      mappings.map(async ({ binding }) => {
        const route = new URL(binding.locator).pathname;
        return [route, await artifacts.check(route, binding.integrity.digest, signal)] as const;
      }),
    );
    return {
      payload,
      publish: () => {
        signal?.throwIfAborted();
        artifacts.publish(entries);
      },
    };
  }
  (await checkedCatalog()).publish();
  return {
    artifact: artifacts.bytes,
    checkedCatalog,
  };
}
