import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { candidateVersion as version } from "../../scripts/candidate-version.js";
import { verifyReleaseArtifacts } from "../../scripts/ci/rc-release-artifacts.js";

const source = { commit: "a".repeat(40), tree: "b".repeat(40), bunLockSha256: "c".repeat(64) };
const baselineCommit = "67c049155399370af1012ecbb38b2c57e80ccc30";
const hash = (text: string, algorithm: "sha256" | "sha512") => new Bun.CryptoHasher(algorithm).update(text);

function packageFixture(name: string) {
  const filename = `pylons-${name}-${version}.tgz`;
  const content = `fixture for ${name}`;
  const sha512 = hash(content, "sha512");
  const item = {
    name: `@pylons/${name}`,
    version,
    filename,
    bytes: Buffer.byteLength(content),
    sha256: hash(content, "sha256").digest("hex"),
    integrity: `sha512-${sha512.copy().digest("base64")}`,
  };
  return { item, content, sha512: sha512.digest("hex") };
}

async function fixture(directory: string) {
  const entries = ["contracts", "core", "source-http", "loader-mf"].map(packageFixture);
  const tarballs = join(directory, "tarballs");
  await mkdir(tarballs);
  for (const { item, content } of entries) await writeFile(join(tarballs, item.filename), content);
  await writeFile(join(directory, "SHA256SUMS"), entries.map(({ item }) => `${item.sha256}  ${item.filename}\n`).join(""));
  await writeFile(join(directory, "SHA512SUMS"), entries.map(({ item, sha512 }) => `${sha512}  ${item.filename}\n`).join(""));
  return {
    schemaVersion: 1,
    source: { ...source },
    baseline: { commit: baselineCommit, profile: "lean-baseline" },
    packages: entries.map(({ item }) => item),
    receipts: { baseline: ["d".repeat(64), "d".repeat(64)], candidate: ["e".repeat(64), "e".repeat(64)] },
    tools: { bun: "1.4.2", compiler: "5.9.3", gzip: "gzip 1.15", brotli: "brotli 1.2.0" },
  };
}

async function bind(directory: string, manifest: Awaited<ReturnType<typeof fixture>>) {
  const text = `${JSON.stringify(manifest)}\n`;
  await writeFile(join(directory, "release-manifest.json"), text);
  return { manifestSha256: hash(text, "sha256").digest("hex"), source, baselineCommit };
}

test("binds the exact retention manifest and rejects post-retention edits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pylons-release-fixture-"));
  try {
    const manifest = await fixture(directory);
    const bound = await bind(directory, manifest);
    await verifyReleaseArtifacts(directory, bound);
    manifest.receipts.candidate = ["f".repeat(64), "f".repeat(64)];
    await bind(directory, manifest);
    await expect(verifyReleaseArtifacts(directory, bound)).rejects.toThrow("changed since retention");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  [
    "wrong tree",
    (manifest) => {
      manifest.source.tree = "f".repeat(40);
    },
    "Unexpected release source",
  ],
  [
    "wrong lock",
    (manifest) => {
      manifest.source.bunLockSha256 = "f".repeat(64);
    },
    "Unexpected release source",
  ],
  [
    "wrong baseline",
    (manifest) => {
      manifest.baseline.commit = "f".repeat(40);
    },
    "Unexpected release baseline",
  ],
  [
    "different receipts",
    (manifest) => {
      manifest.receipts.candidate[1] = "f".repeat(64);
    },
    "matching candidate receipt",
  ],
  [
    "duplicate package",
    (manifest) => {
      manifest.packages[1] = packageFixture("contracts").item;
    },
    "distinct scoped package",
  ],
  [
    "wrong version",
    (manifest) => {
      const item = manifest.packages[0];
      if (item) item.version = "0.1.0-rc.0";
    },
    "Unexpected package metadata",
  ],
  [
    "wrong SRI",
    (manifest) => {
      const item = manifest.packages[0];
      if (item) item.integrity = packageFixture("core").item.integrity;
    },
    "Unexpected package metadata",
  ],
] satisfies [string, (manifest: Awaited<ReturnType<typeof fixture>>) => void, string][])("rejects a bound manifest with %s", async (_, tamper, message) => {
  const directory = await mkdtemp(join(tmpdir(), "pylons-release-fixture-"));
  try {
    const manifest = await fixture(directory);
    tamper(manifest);
    await expect(verifyReleaseArtifacts(directory, await bind(directory, manifest))).rejects.toThrow(message);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects extra, missing, modified and linked files, and a tampered SHA-512 inventory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pylons-release-fixture-"));
  try {
    const bound = await bind(directory, await fixture(directory));
    const extra = join(directory, "tarballs", ".extra");
    const archive = join(directory, "tarballs", packageFixture("core").item.filename);
    await writeFile(extra, "");
    await expect(verifyReleaseArtifacts(directory, bound)).rejects.toThrow("Unexpected file inventory");
    await rm(extra);
    await rm(archive);
    await expect(verifyReleaseArtifacts(directory, bound)).rejects.toThrow("Unexpected file inventory");
    await symlink(join(directory, "SHA256SUMS"), archive);
    await expect(verifyReleaseArtifacts(directory, bound)).rejects.toThrow("ELOOP");
    await rm(archive);
    const { content } = packageFixture("core");
    await writeFile(archive, content.replace("core", "CORE"));
    await expect(verifyReleaseArtifacts(directory, bound)).rejects.toThrow("archive digest");
    await writeFile(archive, content);
    await writeFile(join(directory, "SHA512SUMS"), "");
    await expect(verifyReleaseArtifacts(directory, bound)).rejects.toThrow("Unexpected checksum inventory: SHA512SUMS");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
