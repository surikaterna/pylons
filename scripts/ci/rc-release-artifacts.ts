import assert from "node:assert/strict";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { record } from "../policy.js";
import { releaseArchiveName, releasePackageIdentity } from "../release-input.js";
import { measuredPackages, selectSizeProfile } from "../size-profile.js";
import { readRetentionSource } from "../size-retention.js";

const manifestName = "release-manifest.json";
const sha256Pattern = /^[a-f0-9]{64}$/;
const commitPattern = /^[a-f0-9]{40}$/;
const pinnedTools = { bun: "1.4.2", compiler: "5.9.3", gzip: "gzip 1.15", brotli: "brotli 1.2.0" };
const identities = new Map(
  measuredPackages.map((name) => {
    const identity = releasePackageIdentity(name);
    return [identity.name, { ...identity, filename: releaseArchiveName(name) }];
  }),
);

type ExpectedRelease = {
  manifestSha256: string;
  source: ReturnType<typeof readRetentionSource>;
  baselineCommit: string;
};

async function checkDirectory(path: string, names: readonly string[]): Promise<void> {
  assert((await lstat(path)).isDirectory(), `Expected a real directory: ${path}`);
  assert.deepEqual((await readdir(path)).sort(), [...names].sort(), `Unexpected file inventory: ${path}`);
}

async function readFile(path: string, expectedBytes?: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    assert(info.isFile() && info.nlink === 1, `Expected a single-link regular file: ${path}`);
    if (expectedBytes !== undefined) assert.equal(info.size, expectedBytes, `Unexpected file length: ${path}`);
    return await file.readFile();
  } finally {
    await file.close();
  }
}

function hash(bytes: Buffer, algorithm: "sha256" | "sha512") {
  return new Bun.CryptoHasher(algorithm).update(bytes);
}

function checkRepeatPair(value: unknown, label: string): void {
  assert(
    Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && sha256Pattern.test(value[0]) && value[0] === value[1],
    `Expected two matching ${label} receipt digests`,
  );
}

function checkMetadata(manifest: Record<string, unknown>, expected: ExpectedRelease): void {
  assert.deepEqual(Object.keys(manifest).sort(), ["baseline", "packages", "receipts", "schemaVersion", "source", "tools"], "Unexpected manifest fields");
  assert.equal(manifest.schemaVersion, 1, "Unsupported release manifest schema");
  assert.deepEqual(manifest.source, expected.source, "Unexpected release source commit, tree or lock");
  assert.deepEqual(
    manifest.baseline,
    { commit: expected.baselineCommit, profile: selectSizeProfile("before", expected.baselineCommit) },
    "Unexpected release baseline",
  );
  assert.deepEqual(manifest.tools, pinnedTools, "Unexpected size tools");
  const receipts = record(manifest.receipts);
  assert.deepEqual(Object.keys(receipts).sort(), ["baseline", "candidate"], "Unexpected receipt inventory");
  checkRepeatPair(receipts.baseline, "baseline");
  checkRepeatPair(receipts.candidate, "candidate");
}

async function checkArchive(directory: string, entry: unknown, seen: Set<string>) {
  const item = record(entry);
  assert(typeof item.name === "string" && !seen.has(item.name), "Expected distinct scoped package names");
  const identity = identities.get(item.name);
  assert(identity, `Unexpected release package: ${item.name}`);
  const { bytes } = item;
  assert(typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0, "Invalid archive byte count");
  const archive = await readFile(join(directory, identity.filename), bytes);
  assert.equal(archive.length, bytes, `Unexpected archive byte count: ${identity.filename}`);
  const sha256 = hash(archive, "sha256").digest("hex");
  const sha512 = hash(archive, "sha512");
  const integrity = `sha512-${sha512.copy().digest("base64")}`;
  assert.deepEqual(item, { ...identity, bytes, sha256, integrity }, `Unexpected package metadata or archive digest: ${identity.filename}`);
  seen.add(item.name);
  return { filename: identity.filename, sha256, sha512: sha512.digest("hex") };
}

export async function verifyReleaseArtifacts(directory: string, expected: ExpectedRelease): Promise<void> {
  assert(isAbsolute(directory) && directory === (await realpath(directory)), "Expected a canonical absolute release directory");
  assert(sha256Pattern.test(expected.manifestSha256), "Expected the separately recorded manifest SHA-256");
  await checkDirectory(directory, ["tarballs", manifestName, "SHA256SUMS", "SHA512SUMS"]);
  const data = await readFile(join(directory, manifestName));
  assert.equal(hash(data, "sha256").digest("hex"), expected.manifestSha256, "Release manifest SHA-256 changed since retention");
  const manifest = record(JSON.parse(data.toString("utf8")));
  checkMetadata(manifest, expected);

  const tarballs = join(directory, "tarballs");
  await checkDirectory(
    tarballs,
    [...identities.values()].map(({ filename }) => filename),
  );
  assert(Array.isArray(manifest.packages) && manifest.packages.length === identities.size, "Expected exactly four release packages");
  const seen = new Set<string>();
  const archives = [];
  for (const entry of manifest.packages) archives.push(await checkArchive(tarballs, entry, seen));
  for (const algorithm of ["sha256", "sha512"] as const) {
    const filename = `${algorithm.toUpperCase()}SUMS`;
    const expectedSums = archives.map((archive) => `${archive[algorithm]}  ${archive.filename}\n`).join("");
    assert.equal((await readFile(join(directory, filename))).toString("utf8"), expectedSums, `Unexpected checksum inventory: ${filename}`);
  }
}

if (import.meta.main) {
  assert.equal(Bun.version, pinnedTools.bun, "Expected pinned Bun; no runtime fallback");
  const [directory, manifestSha256, commit, baselineCommit, extra] = process.argv.slice(2);
  assert(directory && manifestSha256 && commit && baselineCommit && extra === undefined, "Expected directory, manifest SHA-256, source SHA and baseline SHA");
  assert(commitPattern.test(commit) && commitPattern.test(baselineCommit), "Expected full commit IDs");
  await verifyReleaseArtifacts(directory, { manifestSha256, source: readRetentionSource(process.cwd(), commit), baselineCommit });
  console.log(`Retained RC inventory and source verified against manifest SHA-256 ${manifestSha256}`);
}
