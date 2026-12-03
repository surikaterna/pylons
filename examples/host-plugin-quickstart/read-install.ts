import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { fields, rows, text, unique } from "./catalog-fields.js";
import { limits } from "./mf-release.js";
import { composeCatalog } from "./operator-catalog.js";

const metadataBytes = 16_384;

async function readFile(path: string, maximumBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maximumBytes) throw new Error(`Not a bounded regular install file: ${path}`);
    const buffer = new Uint8Array(maximumBytes + 1);
    let length = 0;
    while (length < buffer.length) {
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

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path, metadataBytes)));
}

async function installDirectory(root: string, name: string) {
  const path = join(root, name);
  if (!(await lstat(path)).isDirectory()) throw new Error(`Not an install directory: ${name}`);
  return path;
}

async function installedPackages(root: string) {
  const manifest = fields(await readJson(join(root, "installed.json")), ["schemaVersion", "declarations"]);
  if (manifest.schemaVersion !== 1) throw new Error("Unsupported install catalog version");
  const names = rows(manifest.declarations, "declarations").map((name) => text(name, "declaration filename", /^[A-Za-z0-9_-]{1,128}\.package\.json$/));
  unique(names, "installed declaration filename");
  const directory = await installDirectory(root, "declarations");
  return Promise.all(names.map((name) => readJson(join(directory, name))));
}

export async function readInstall(directory: string) {
  const root = await realpath(directory);
  const [packages, operator] = await Promise.all([installedPackages(root), readJson(join(root, "operator.json"))]);
  // Validate before listening. The longest loopback origin also bounds loader metadata size.
  const payload = { packages, operator };
  const { mappings } = await composeCatalog("http://127.0.0.1:65535", payload);
  const artifactDirectory = await installDirectory(root, "artifacts");
  const artifacts = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const { binding } of mappings) {
    const route = new URL(binding.locator).pathname;
    const bytes = await readFile(join(artifactDirectory, route.slice("/artifacts/".length)), limits.maximumBytes);
    if (new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== binding.integrity.digest) throw new Error(`Unapproved remote script: ${route}`);
    artifacts.set(route, bytes);
  }
  return { catalog: JSON.stringify(payload), artifacts };
}
