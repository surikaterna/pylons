import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contractsManifest, coreManifest, loaderManifest, sourceManifest } from "../scripts/package-policy.js";
import { preparePackageArchives, type ReleasePackage, releaseArchiveName } from "../scripts/release-input.js";

const packages = { contracts: contractsManifest, core: coreManifest, "source-http": sourceManifest, "loader-mf": loaderManifest };
const names = ["contracts", "core", "source-http", "loader-mf"] satisfies ReleasePackage[];
let scratch: string;
let input: string;
let checksums: string;
let output: string;

async function writeArchive(name: ReleasePackage, manifest: unknown) {
  const archive = new Bun.Archive({ "package/package.json": JSON.stringify(manifest) }, { compress: "gzip" });
  await writeFile(join(input, releaseArchiveName(name)), await archive.bytes());
}

async function writeChecksums() {
  const lines = [];
  for (const name of names) {
    const filename = releaseArchiveName(name);
    const sha256 = new Bun.CryptoHasher("sha256").update(await readFile(join(input, filename))).digest("hex");
    lines.push(`${sha256}  ${filename}`);
  }
  await writeFile(checksums, `${lines.join("\n")}\n`);
}

function prepare(args = ["--release-tarballs", input, checksums]) {
  // There is no workspace here: explicit mode cannot succeed by packing one.
  return preparePackageArchives(scratch, output, ["contracts"], args);
}

beforeEach(async () => {
  scratch = await mkdtemp("/tmp/opencode/pylons-release-input-");
  input = join(scratch, "input");
  checksums = join(scratch, "SHA256SUMS");
  output = join(scratch, "output");
  await mkdir(input);
  await mkdir(output);
  for (const name of names) await writeArchive(name, packages[name]);
  await writeChecksums();
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

test("release mode snapshots the exact four digest-checked files independently of the requested package subset", async () => {
  await prepare();
  for (const name of names) {
    const filename = releaseArchiveName(name);
    expect(await readFile(join(output, filename))).toEqual(await readFile(join(input, filename)));
  }
});

test("explicit release mode rejects a relative directory, absent directory or absent archive", async () => {
  await expect(prepare(["--release-tarballs", "relative", checksums])).rejects.toThrow("absolute directory");
  await expect(prepare(["--release-tarballs", join(scratch, "missing"), checksums])).rejects.toThrow("existing release tarball directory");
  await rm(join(input, releaseArchiveName("source-http")));
  await expect(prepare()).rejects.toThrow("exactly the four expected archives");
});

test("private authoring is rejected as a fifth archive and as an extra checksum even with a matching digest", async () => {
  const filename = "pylons-authoring-0.0.0.tgz";
  const manifest = await readFile("packages/authoring/manifest.json");
  const bytes = await new Bun.Archive({ "package/package.json": manifest }, { compress: "gzip" }).bytes();
  await writeFile(join(input, filename), bytes);
  const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  await writeFile(checksums, `${digest}  ${filename}\n`, { flag: "a" });
  await expect(prepare()).rejects.toThrow("exactly the four expected archives");
  await rm(join(input, filename));
  await expect(prepare()).rejects.toThrow("Invalid release SHA-256 inventory entry");
});

test("release mode rejects an extra archive or a symlink with the correct digest", async () => {
  const unexpected = join(input, "unexpected.tgz");
  await writeFile(unexpected, "");
  await expect(prepare()).rejects.toThrow("exactly the four expected archives");
  await rm(unexpected);
  const path = join(input, releaseArchiveName("contracts"));
  const target = join(scratch, "original.tgz");
  await rename(path, target);
  await symlink(target, path);
  await expect(prepare()).rejects.toThrow("regular release input");
});

test("release mode requires complete independent SHA-256 evidence", async () => {
  const [first] = (await readFile(checksums, "utf8")).split("\n");
  await writeFile(checksums, `${first}\n`);
  await expect(prepare()).rejects.toThrow("Incomplete release SHA-256 inventory");
  await writeFile(checksums, `${first}\n${first}\n`);
  await expect(prepare()).rejects.toThrow("Invalid release SHA-256 inventory entry");
  await rm(checksums);
  await expect(prepare()).rejects.toThrow("regular release input");
});

test("release mode rejects a substituted archive before parsing it", async () => {
  await writeFile(join(input, releaseArchiveName("core")), "substituted bytes");
  await expect(prepare()).rejects.toThrow(`SHA-256 mismatch for ${releaseArchiveName("core")}`);
});

test("release mode rejects swapped source and core even when checksums match the supplied names", async () => {
  await writeArchive("core", sourceManifest);
  await writeArchive("source-http", coreManifest);
  await writeChecksums();
  await expect(prepare()).rejects.toThrow(`Invalid packed manifest for ${releaseArchiveName("core")}`);
});

test("release mode rejects a changed version or sibling dependency pin even with updated checksums", async () => {
  await writeArchive("contracts", { ...contractsManifest, version: "0.0.0" });
  await writeChecksums();
  await expect(prepare()).rejects.toThrow(`Invalid packed manifest for ${releaseArchiveName("contracts")}`);
  await rm(join(output, releaseArchiveName("contracts")));
  await writeArchive("contracts", contractsManifest);
  await writeArchive("source-http", { ...sourceManifest, dependencies: { "@pylons/contracts": "workspace:*" } });
  await writeChecksums();
  await expect(prepare()).rejects.toThrow(`Invalid packed manifest for ${releaseArchiveName("source-http")}`);
});
