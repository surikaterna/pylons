import assert from "node:assert/strict";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { installFromCache, stageRegistryCache } from "../tests/quickstart/packed-cache.js";
import { consumerLock } from "../tests/quickstart/packed-lock.js";
import { stagePackedTarball, verifyInstalledTarball } from "../tests/quickstart/packed-members.js";
import {
  assertSizeGraph,
  expectedSizeRegistryVersion,
  installedPylons,
  type MeasuredPackage,
  measuredPackages,
  type SizeTarget,
  type SizeVersion,
  verifySizePackage,
} from "./size-profile.js";

type Archive = Awaited<ReturnType<typeof stagePackedTarball>>;

function sizeDigest(bytes: Uint8Array) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

export async function installSizeWorkspace(cwd: string) {
  const lockPath = join(cwd, "bun.lock");
  const frozen = await Bun.file(lockPath).text();
  const workspaceLock: unknown = Bun.JSONC.parse(frozen);
  assert.ok(workspaceLock && typeof workspaceLock === "object" && "packages" in workspaceLock);
  const { packages } = workspaceLock;
  assert.ok(packages && typeof packages === "object" && !Array.isArray(packages));
  const resolutions = Object.values(packages).flatMap((record: unknown) => {
    assert.ok(Array.isArray(record));
    const [resolution]: unknown[] = record;
    assert.ok(typeof resolution === "string");
    if (record.length === 1 && /^[\w@/-]+@workspace:[\w/-]+$/.test(resolution)) return [];
    assert.equal(record.length, 4, `Unsupported workspace install lock record: ${resolution}`);
    return [resolution];
  });
  await frozenSizeInstall(cwd, frozen, resolutions);
  return { workspaceLock, workspaceLockSha256: sizeDigest(Buffer.from(frozen)) };
}

async function frozenSizeInstall(cwd: string, frozen: string, resolutions: readonly string[]) {
  const cache = join(cwd, "cache");
  await stageRegistryCache(cwd, cache, resolutions);
  const result = installFromCache(cwd, cache);
  assert.equal(result.exitCode, 0, `Frozen offline install failed in ${cwd}:\n${result.stdout}${result.stderr}`);
  assert.equal(await Bun.file(join(cwd, "bun.lock")).text(), frozen, "Frozen install rewrote its lock");
}

function archiveFilename(name: MeasuredPackage, version: SizeVersion) {
  return `pylons-${name}-${version}.tgz`;
}

export async function readSizeManifests(cwd: string, target: SizeTarget) {
  const manifests = new Map<MeasuredPackage, unknown>();
  for (const name of measuredPackages) {
    const manifest: unknown = await Bun.file(join(cwd, "packages", name, "package.json")).json();
    verifySizePackage(manifest, name, target);
    manifests.set(name, manifest);
  }
  return manifests;
}

async function measureArchive(cwd: string, source: string, name: MeasuredPackage, target: SizeTarget, archived: unknown) {
  const archive = await stagePackedTarball(cwd, join(source, archiveFilename(name, target.version)), { name: `@pylons/${name}`, version: target.version });
  assert.deepEqual(archive.manifest, archived, `Packed manifest does not match archived package: ${name}`);
  verifyPackedExports(archive, name);
  const file = Bun.file(join(cwd, archive.path));
  const members = await new Bun.Archive(await file.bytes()).files();
  const code = [...members.keys()].filter((member) => /\.(?:js|d\.ts)$/.test(member));
  assert(code.length > 0, `No packed code in ${name}`);
  if (target.profile !== "historical-zod-baseline") {
    for (const member of [...code, "package/package.json"]) {
      const packed = members.get(member);
      assert(packed, `Missing ${name}: ${member}`);
      assert.doesNotMatch(await packed.text(), /\bzod\b/i, `${name}: ${member}`);
    }
  }
  return { archive, file: { name, bytes: file.size, sha256: archive.sha256, code: code.length } };
}

function verifyPackedExports({ manifest, members }: Archive, name: MeasuredPackage) {
  assert(manifest && typeof manifest === "object" && "exports" in manifest, `Missing exports in packed ${name}`);
  const exports = manifest.exports;
  assert(exports && typeof exports === "object" && !Array.isArray(exports), `Expected export map in packed ${name}`);
  const entries: [string, unknown][] = Object.entries(exports);
  assert(entries.length > 0, `Empty export map in packed ${name}`);
  for (const [subpath, conditions] of entries) {
    const label = `${name} export ${subpath}`;
    assert(conditions && typeof conditions === "object" && "import" in conditions && "types" in conditions, `${label}: expected import and types`);
    const { import: js, types } = conditions;
    assert(typeof js === "string" && /^\.\/dist\/[\w-]+\.js$/.test(js), `${label}: invalid import target`);
    assert(typeof types === "string" && /^\.\/dist\/[\w-]+\.d\.ts$/.test(types), `${label}: invalid types target`);
    assert(members.has(js.slice(2)), `${label}: missing packed target ${js}`);
    assert(members.has(types.slice(2)), `${label}: missing packed target ${types}`);
  }
}

async function verifyLocalInventory(cwd: string, tarballs: Readonly<Record<string, Archive>>) {
  const receipts = [];
  for (const [name, archive] of Object.entries(tarballs)) {
    await verifyInstalledTarball(cwd, name, archive);
    receipts.push({ name, path: archive.path, verifiedMembers: archive.members.size });
  }
  return receipts;
}

export async function installSizeConsumer(
  cwd: string,
  source: string,
  workspaceLock: unknown,
  target: SizeTarget,
  manifests: ReadonlyMap<MeasuredPackage, unknown>,
) {
  assert.deepEqual(
    (await readdir(source)).sort(),
    measuredPackages.map((name) => archiveFilename(name, target.version)).sort(),
    "Unexpected packed size archive inventory",
  );
  await mkdir(join(cwd, "tarballs"), { recursive: true });
  const files = [];
  const tarballs: Record<string, Archive> = {};
  for (const name of measuredPackages) {
    const measured = await measureArchive(cwd, source, name, target, manifests.get(name));
    files.push(measured.file);
    if (installedPylons.some((local) => local === name)) tarballs[`@pylons/${name}`] = measured.archive;
  }
  const { manifest, lock, registryResolutions } = consumerLock(workspaceLock, {}, {}, tarballs, "pylons-size-consumer");
  assertSizeGraph(target.profile, Object.keys(lock.packages));
  for (const resolution of registryResolutions) {
    const name = resolution.slice(0, resolution.lastIndexOf("@"));
    assert.equal(resolution, `${name}@${expectedSizeRegistryVersion(name)}`, `Unexpected size registry resolution: ${resolution}`);
  }
  const frozen = `${JSON.stringify(lock, null, 2)}\n`;
  await Bun.write(join(cwd, "package.json"), JSON.stringify(manifest));
  await Bun.write(join(cwd, "bun.lock"), frozen);
  await frozenSizeInstall(cwd, frozen, registryResolutions);
  return { files, verified: await verifyLocalInventory(cwd, tarballs), consumerLockSha256: sizeDigest(Buffer.from(frozen)), registryResolutions };
}
