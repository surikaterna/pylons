import { constants } from "node:fs";
import { lstat, open, readdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { capture } from "./pack-check.js";
import {
  contractsManifest,
  coreManifest,
  loaderManifest,
  sourceManifest,
  validateContractsManifest,
  validateCoreManifest,
  validateLoaderManifest,
  validateSourceManifest,
} from "./package-policy.js";
import { FoundationError } from "./policy.js";

const policy = {
  contracts: { manifest: contractsManifest, validate: validateContractsManifest },
  core: { manifest: coreManifest, validate: validateCoreManifest },
  "source-http": { manifest: sourceManifest, validate: validateSourceManifest },
  "loader-mf": { manifest: loaderManifest, validate: validateLoaderManifest },
};

export type ReleasePackage = keyof typeof policy;
const releasePackages: readonly ReleasePackage[] = ["contracts", "core", "source-http", "loader-mf"];

export function releasePackageIdentity(packageName: ReleasePackage): { name: string; version: string } {
  const { name, version } = policy[packageName].manifest;
  return { name, version };
}

export function releaseArchiveName(name: ReleasePackage): string {
  const identity = releasePackageIdentity(name);
  return `${identity.name.slice(1).replace("/", "-")}-${identity.version}.tgz`;
}

async function readRegular(path: string): Promise<Buffer> {
  if (!(await lstat(path, { throwIfNoEntry: false }))?.isFile()) throw new FoundationError(`Expected a regular release input: ${path}`);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new FoundationError(`Expected a regular release input: ${path}`);
    return await file.readFile();
  } finally {
    await file.close();
  }
}

function checksums(text: string, names: ReadonlySet<string>): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  for (const line of text.replace(/\r?\n$/, "").split(/\r?\n/)) {
    const [, sha256, filename] = /^([a-f0-9]{64}) {2}(\S+)$/.exec(line) ?? [];
    if (!sha256 || !filename || !names.has(filename) || result.has(filename)) throw new FoundationError("Invalid release SHA-256 inventory entry");
    result.set(filename, sha256);
  }
  if (result.size !== names.size) throw new FoundationError("Incomplete release SHA-256 inventory");
  return result;
}

function validateArchive(destination: string, name: ReleasePackage): void {
  const filename = releaseArchiveName(name);
  try {
    const manifest: unknown = JSON.parse(capture(["tar", "-xOf", join(destination, filename), "package/package.json"], destination));
    policy[name].validate(manifest);
  } catch (error) {
    throw new FoundationError(`Invalid packed manifest for ${filename}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function stageReleaseArchives(destination: string, input: string, checksumFile: string): Promise<void> {
  const directory = resolve(input);
  if (!(await lstat(directory, { throwIfNoEntry: false }))?.isDirectory()) throw new FoundationError("Expected an existing release tarball directory");
  const names = new Set(releasePackages.map(releaseArchiveName));
  const entries = await readdir(directory);
  if (entries.length !== names.size || entries.some((name) => !names.has(name)))
    throw new FoundationError("Release tarball directory must contain exactly the four expected archives");
  const expected = checksums((await readRegular(checksumFile)).toString("utf8"), names);
  for (const name of releasePackages) {
    const filename = releaseArchiveName(name);
    const bytes = await readRegular(join(directory, filename));
    const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    if (digest !== expected.get(filename)) throw new FoundationError(`Release SHA-256 mismatch for ${filename}`);
    // Consumers read the verified snapshot, never the mutable input path.
    await writeFile(join(destination, filename), bytes, { flag: "wx" });
    validateArchive(destination, name);
  }
}

export async function preparePackageArchives(root: string, destination: string, packages: readonly ReleasePackage[], args: readonly string[]): Promise<void> {
  if (Bun.version !== "1.4.2") throw new FoundationError("Bun 1.4.2 is required; no runtime fallback");
  if (args.length > 0) {
    const [option, directory, checksumFile] = args;
    if (args.length !== 3 || option !== "--release-tarballs" || !directory || !checksumFile || !isAbsolute(directory) || !isAbsolute(checksumFile)) {
      throw new FoundationError("Expected --release-tarballs <absolute directory> <absolute SHA256SUMS>");
    }
    await stageReleaseArchives(destination, directory, checksumFile);
    return;
  }
  for (const name of packages) {
    const cwd = join(root, "packages", name);
    const manifest: unknown = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
    policy[name].validate(manifest);
    capture([process.execPath, "pm", "pack", "--destination", destination], cwd);
    validateArchive(destination, name);
  }
  const outputs = (await readdir(destination)).filter((name) => name.endsWith(".tgz"));
  if (outputs.length !== packages.length) throw new FoundationError("Unexpected number of actual Bun tarballs");
}
