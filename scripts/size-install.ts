import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { installFromCache, stageRegistryCache } from "../tests/quickstart/packed-cache.js";
import { consumerLock } from "../tests/quickstart/packed-lock.js";
import { stagePackedTarball, verifyInstalledTarball } from "../tests/quickstart/packed-members.js";
import { assertSizeGraph, expectedSizeVersion, installedPylons, measuredPackages, type SizeProfile } from "./size-profile.js";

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

async function measureArchive(cwd: string, source: string, name: string, profile: SizeProfile) {
  const archive = await stagePackedTarball(cwd, join(source, `pylons-${name}-0.0.0.tgz`));
  const file = Bun.file(join(cwd, archive.path));
  const members = await new Bun.Archive(await file.bytes()).files();
  const code = [...members.keys()].filter((member) => /\.(?:js|d\.ts)$/.test(member));
  assert(code.length > 0, `No packed code in ${name}`);
  if (profile !== "historical-zod-baseline") {
    for (const member of [...code, "package/package.json"]) {
      const packed = members.get(member);
      assert(packed, `Missing ${name}: ${member}`);
      assert.doesNotMatch(await packed.text(), /\bzod\b/i, `${name}: ${member}`);
    }
  }
  return { archive, file: { name, bytes: file.size, sha256: archive.sha256, code: code.length } };
}

async function verifyLocalInventory(cwd: string, tarballs: Readonly<Record<string, Archive>>) {
  const receipts = [];
  for (const [name, archive] of Object.entries(tarballs)) {
    await verifyInstalledTarball(cwd, name, archive);
    receipts.push({ name, path: archive.path, verifiedMembers: archive.members.size });
  }
  return receipts;
}

export async function installSizeConsumer(cwd: string, source: string, workspaceLock: unknown, profile: SizeProfile) {
  await mkdir(join(cwd, "tarballs"), { recursive: true });
  const files = [];
  const tarballs: Record<string, Archive> = {};
  for (const name of measuredPackages) {
    const measured = await measureArchive(cwd, source, name, profile);
    files.push(measured.file);
    if (installedPylons.some((local) => local === name)) tarballs[`@pylons/${name}`] = measured.archive;
  }
  const { manifest, lock, registryResolutions } = consumerLock(workspaceLock, {}, {}, tarballs, "pylons-size-consumer");
  assertSizeGraph(profile, Object.keys(lock.packages));
  for (const resolution of registryResolutions) {
    const name = resolution.slice(0, resolution.lastIndexOf("@"));
    assert.equal(resolution, `${name}@${expectedSizeVersion(name)}`, `Unexpected size registry resolution: ${resolution}`);
  }
  const frozen = `${JSON.stringify(lock, null, 2)}\n`;
  await Bun.write(join(cwd, "package.json"), JSON.stringify(manifest));
  await Bun.write(join(cwd, "bun.lock"), frozen);
  await frozenSizeInstall(cwd, frozen, registryResolutions);
  return { files, verified: await verifyLocalInventory(cwd, tarballs), consumerLockSha256: sizeDigest(Buffer.from(frozen)), registryResolutions };
}
