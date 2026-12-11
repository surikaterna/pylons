import assert from "node:assert/strict";
import { lstat, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PackedTarball } from "./packed-lock.js";

type Archive = PackedTarball & { sha256: string; members: ReadonlyMap<string, string> };
type ExpectedPackage = Readonly<{ name: string; version: string }>;
const memberPath = /^package\/(?:package\.json|LICENSE|README\.md|dist\/[\w-]+\.(?:js|d\.ts))$/;

function digest(bytes: Uint8Array) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function archiveNames(bytes: Uint8Array, source: string) {
  // Bun.Archive exposes regular files only. Check the original headers for unsafe or duplicate entries first.
  const listing = Bun.spawnSync(["tar", "--numeric-owner", "--utc", "--quoting-style=escape", "-tvzf", "-"], {
    stdin: bytes,
    env: { ...process.env, LC_ALL: "C", TAR_OPTIONS: "" },
    timeout: 5000,
  });
  assert.equal(listing.exitCode, 0, `Cannot list packed archive ${source}: ${listing.stderr.toString()}`);
  const names = new Set<string>();
  for (const line of listing.stdout.toString().trimEnd().split("\n")) {
    const name = /^-[rwx-]{9}\s+\d+\/\d+\s+\d+\s+\d{4}-\d\d-\d\d \d\d:\d\d (.+)$/.exec(line)?.[1];
    assert.ok(name && memberPath.test(name) && !names.has(name), `Unsafe or duplicate packed member in ${source}: ${line}`);
    names.add(name);
  }
  return names;
}

export async function stagePackedTarball(cwd: string, source: string, expected?: ExpectedPackage): Promise<Archive> {
  const bytes = await Bun.file(source).bytes();
  const names = archiveNames(bytes, source);
  const files = await new Bun.Archive(bytes).files();
  assert.deepEqual(new Set(files.keys()), names, `Packed archive readers disagree for ${source}`);
  const metadata = files.get("package/package.json");
  assert.ok(metadata, `Missing package.json in ${source}`);
  const manifest: unknown = JSON.parse(await metadata.text());
  // Two-argument callers are the historical 0.0.0 packed consumer.
  const version = expected?.version ?? "0.0.0";
  assert(manifest && typeof manifest === "object" && "version" in manifest && manifest.version === version, `Expected version ${version} in ${source}`);
  if (expected) assert("name" in manifest && manifest.name === expected.name, `Expected package ${expected.name} in ${source}`);
  const members = new Map<string, string>();
  for (const [name, file] of files) members.set(name.slice("package/".length), digest(await file.bytes()));
  const sha256 = digest(bytes);
  const integrity = `sha512-${new Bun.CryptoHasher("sha512").update(bytes).digest("base64")}`;
  // Bun 1.4.2 can reuse a local archive by relative path even when its lock integrity changed.
  const path = `./tarballs/${sha256}.tgz`;
  await writeFile(join(cwd, path), bytes, { flag: "wx" });
  return { path, manifest, version, integrity, sha256, members };
}

async function installedMembers(cwd: string, name: string) {
  const packageDir = join(cwd, "node_modules", name);
  assert.equal(await realpath(packageDir), packageDir, `Unexpected installed package location: ${name}`);
  const files = new Map<string, string>();
  const entries = await readdir(packageDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "dist" && entry.isDirectory()) {
      for (const file of await readdir(join(packageDir, "dist"))) files.set(`dist/${file}`, join(packageDir, "dist", file));
    } else {
      files.set(entry.name, join(packageDir, entry.name));
    }
  }
  return files;
}

export async function verifyInstalledTarball(cwd: string, name: string, archive: Archive) {
  const installed = await installedMembers(cwd, name);
  assert.deepEqual(new Set(installed.keys()), new Set(archive.members.keys()), `Packed member inventory mismatch: ${name}`);
  for (const [member, expected] of archive.members) {
    const file = installed.get(member);
    assert.ok(file && (await lstat(file)).isFile(), `Expected regular installed file: ${name}/${member}`);
    const actual = digest(await Bun.file(file).bytes());
    assert.equal(actual, expected, `Packed member digest mismatch: ${name}/${member} from ${archive.sha256}`);
  }
}
