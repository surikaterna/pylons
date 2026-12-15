import { dlopen, FFIType, ptr } from "bun:ffi";
import assert from "node:assert/strict";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { candidateVersion } from "./candidate-version.js";
import { capture } from "./pack-check.js";
import { measuredPackages, type SizeProfile } from "./size-profile.js";
import type { reportSizeRepeats } from "./size-receipt.js";

export const retainedSizeVersion = candidateVersion;
type ValidatedRepeats = ReturnType<typeof reportSizeRepeats>;
type RetentionEvidence = {
  source: ReturnType<typeof readRetentionSource>;
  baseline: { commit: string; profile: SizeProfile };
  baselineReceiptSha256: ValidatedRepeats["receiptSha256"];
  candidate: ValidatedRepeats;
  tools: { bun: string; compiler: string; gzip: string; brotli: string };
};

function within(directory: string, path: string) {
  const delta = relative(directory, path);
  return delta !== ".." && !delta.startsWith(`..${sep}`) && !isAbsolute(delta);
}

export async function freshRetentionPath(path: string, root: string, scratchParent: string): Promise<string> {
  assert(isAbsolute(path) && path === resolve(path) && !path.includes("\0"), "Retention path must be a normalized absolute directory");
  const output = join(await realpath(dirname(path)), basename(path));
  assert(!(await lstat(output, { throwIfNoEntry: false })), "Retention output already exists");
  assert(!within(await realpath(root), output) && !within(scratchParent, output), "Retention output must be outside the checkout and size scratch");
  return output;
}

export function assertRetentionHead(root: string, commit: string): void {
  assert.equal(capture(["git", "rev-parse", "--verify", "HEAD"], root).trim(), commit, "Retention requires the candidate to be the checkout HEAD");
  assert.equal(capture(["git", "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"], root), "", "Retention requires a clean checkout");
}

export function readRetentionSource(root: string, commit: string) {
  assertRetentionHead(root, commit);
  const tree = capture(["git", "rev-parse", "--verify", `${commit}^{tree}`], root).trim();
  const bunLockSha256 = new Bun.CryptoHasher("sha256").update(capture(["git", "show", `${commit}:bun.lock`], root)).digest("hex");
  return { commit, tree, bunLockSha256 };
}

function archiveIdentity(name: (typeof measuredPackages)[number]) {
  return { name: `@pylons/${name}`, version: retainedSizeVersion, filename: `pylons-${name}-${retainedSizeVersion}.tgz` };
}

async function readArchive(path: string, expected: { bytes: number; sha256: string }) {
  const regular = (info: Awaited<ReturnType<typeof lstat>> | undefined) => info?.isFile() && info.nlink === 1;
  assert(regular(await lstat(path, { throwIfNoEntry: false })), `Expected a single-link regular archive: ${path}`);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    assert(regular(info), `Expected a single-link regular archive: ${path}`);
    assert.equal(info.size, expected.bytes, `Archive length differs from receipt: ${path}`);
    const bytes = await file.readFile();
    assert.equal(bytes.length, expected.bytes, `Archive length differs from receipt: ${path}`);
    assert.equal(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"), expected.sha256, `Archive SHA-256 differs from receipt: ${path}`);
    return bytes;
  } finally {
    await file.close();
  }
}

async function verifyInventory(directory: string) {
  assert((await lstat(directory, { throwIfNoEntry: false }))?.isDirectory(), "Expected an original size tarball directory");
  assert.deepEqual(
    (await readdir(directory)).sort(),
    measuredPackages.map((name) => archiveIdentity(name).filename).sort(),
    "Retention requires exactly the four original archives",
  );
}

async function stageArchives(staging: string, repeats: readonly [string, string], archives: ValidatedRepeats["archives"]) {
  for (const directory of repeats) await verifyInventory(directory);
  const tarballs = join(staging, "tarballs");
  await mkdir(tarballs);
  const packages = [];
  const sha512sums = [];
  for (const name of measuredPackages) {
    const identity = archiveIdentity(name);
    const expected = archives.get(name);
    assert(expected, `Missing validated archive receipt for ${name}`);
    const bytes = await readArchive(join(repeats[0], identity.filename), expected);
    await readArchive(join(repeats[1], identity.filename), expected);
    const sha512 = new Bun.CryptoHasher("sha512").update(bytes);
    sha512sums.push(`${sha512.copy().digest("hex")}  ${identity.filename}\n`);
    packages.push({ ...identity, bytes: expected.bytes, sha256: expected.sha256, integrity: `sha512-${sha512.digest("base64")}` });
    await writeFile(join(tarballs, identity.filename), bytes, { flag: "wx" });
  }
  await writeFile(join(staging, "SHA256SUMS"), packages.map(({ sha256, filename }) => `${sha256}  ${filename}\n`).join(""), { flag: "wx" });
  await writeFile(join(staging, "SHA512SUMS"), sha512sums.join(""), { flag: "wx" });
  return packages;
}

function publishDirectory(staging: string, output: string): void {
  assert.equal(process.platform, "linux", "Atomic no-clobber retention requires Linux");
  // Ordinary rename replaces an empty destination directory. Require the kernel's no-replace operation.
  const AT_FDCWD = -100;
  const RENAME_NOREPLACE = 1;
  const libc = dlopen("libc.so.6", {
    renameat2: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  });
  try {
    const from = Buffer.from(`${staging}\0`);
    const to = Buffer.from(`${output}\0`);
    assert.equal(
      libc.symbols.renameat2(AT_FDCWD, ptr(from), AT_FDCWD, ptr(to), RENAME_NOREPLACE),
      0,
      "Could not atomically publish retention output without replacing the destination",
    );
  } finally {
    libc.close();
  }
}

/**
 * V1 pre-upload input is the published directory only. Check the expected source and baseline
 * against trusted revisions, and require exactly the four RC filenames in tarballs/ and in each
 * checksum inventory (lowercase hex, two spaces, basename, LF). Match size and both hashes to
 * the manifest; `integrity` is SHA-512 SRI of the same bytes. Receipt digests are for the compact
 * receipt JSON reported by the size gate, in repeat order, without a trailing newline.
 */
export async function retainSizeArtifacts(
  output: string,
  repeats: readonly [string, string],
  { source, baseline, baselineReceiptSha256, candidate, tools }: RetentionEvidence,
  beforePublish: () => void | Promise<void>,
): Promise<void> {
  assert.equal(source.bunLockSha256, candidate.bunLockSha256, "Candidate lock differs from the validated size receipt");
  const staging = await mkdtemp(join(dirname(output), ".pylons-size-retain-"));
  try {
    const packages = await stageArchives(staging, repeats, candidate.archives);
    const manifest = {
      schemaVersion: 1,
      source,
      baseline,
      packages,
      receipts: { baseline: baselineReceiptSha256, candidate: candidate.receiptSha256 },
      tools,
    };
    await writeFile(join(staging, "release-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
    await beforePublish();
    publishDirectory(staging, output);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
