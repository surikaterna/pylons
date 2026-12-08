import { test } from "bun:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { capture } from "../../scripts/pack-check.js";
import { installFromCache, stageRegistryCache } from "./packed-cache.js";
import { consumerLock } from "./packed-lock.js";
import { stagePackedTarball, verifyInstalledTarball } from "./packed-members.js";

const name = "@pylons/contracts";
const archiveFile = "pylons-contracts-0.0.0.tgz";
const publicEntry = 'export { value } from "./private.js";';
const workspace: unknown = Bun.JSONC.parse(await Bun.file(join(import.meta.dir, "../../bun.lock")).text());
const registry = { "playwright-core": "1.63.0" };
const dev = { vite: "5.4.21", "es-module-lexer": "2.3.2" };

async function scratchTest(exercise: (scratch: string) => Promise<void>) {
  const scratch = await mkdtemp("/tmp/opencode/pylons-packed-members-test-");
  try {
    await exercise(scratch);
  } finally {
    await rm(scratch, { recursive: true });
  }
}

async function pack(cwd: string, value: string) {
  await Bun.write(join(cwd, "package.json"), JSON.stringify({ name, version: "0.0.0", type: "module", exports: "./dist/index.js", files: ["dist"] }));
  await Bun.write(join(cwd, "dist/index.js"), publicEntry);
  await Bun.write(join(cwd, "dist/private.js"), `export const value = ${JSON.stringify(value)};`);
  capture([process.execPath, "pm", "pack", "--destination", cwd], cwd);
  return join(cwd, archiveFile);
}

async function install(cwd: string, source: string, cache: string, withDev: boolean, legacy?: "seed" | "reuse") {
  await mkdir(join(cwd, "tarballs"), { recursive: true });
  const archive = await stagePackedTarball(cwd, source);
  const path = legacy ? `./tarballs/${archiveFile}` : archive.path;
  if (legacy) await copyFile(join(cwd, archive.path), join(cwd, path));
  const { manifest, lock, registryResolutions } = consumerLock(workspace, registry, withDev ? dev : {}, { [name]: { ...archive, path } });
  const frozen = JSON.stringify(lock);
  await Bun.write(join(cwd, "package.json"), JSON.stringify(manifest));
  await Bun.write(join(cwd, "bun.lock"), frozen);
  if (legacy === "seed") await stageRegistryCache(cwd, cache, registryResolutions);
  const result = installFromCache(cwd, cache);
  assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
  assert.equal(await Bun.file(join(cwd, "bun.lock")).text(), frozen);
  for (const tool of Object.keys(dev)) {
    assert.equal(await Bun.file(join(cwd, "node_modules", tool, "package.json")).exists(), withDev);
  }
  return archive;
}

async function servedBundle(cwd: string) {
  const entry = join(cwd, "entry.js");
  await Bun.write(entry, `export { value } from "${name}";`);
  const { success, outputs } = await Bun.build({ entrypoints: [entry], target: "browser" });
  const [file] = outputs;
  assert.ok(success && file);
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(file) });
  try {
    const response = await fetch(new URL("editor.js", server.url));
    assert.equal(response.status, 200);
    return await response.text();
  } finally {
    await server.stop(true);
  }
}

for (const withDev of [false, true]) {
  test(`warm Bun cache uses immutable archive bytes and rejects stale private JS (dev=${withDev})`, async () => {
    await scratchTest(async (scratch) => {
      const old = await pack(join(scratch, "old"), "old-release");
      const updated = await pack(join(scratch, "updated"), "new-release");
      const cache = join(scratch, "cache");
      const seeded = join(scratch, "seeded");
      const stale = join(scratch, "stale");
      const oldArchive = await install(seeded, old, cache, withDev, "seed");
      const staleArchive = await install(stale, updated, cache, withDev, "reuse");
      assert.notEqual(oldArchive.path, staleArchive.path);
      assert.deepEqual(oldArchive.manifest, staleArchive.manifest);
      assert.equal(oldArchive.members.get("dist/index.js"), staleArchive.members.get("dist/index.js"));
      assert.equal(await Bun.file(join(stale, "node_modules", name, "dist/index.js")).text(), publicEntry);
      await verifyInstalledTarball(seeded, name, oldArchive);
      await assert.rejects(verifyInstalledTarball(stale, name, staleArchive), /Packed member digest mismatch: .*\/private\.js/);
      const oldFixed = join(scratch, "old-fixed");
      const newFixed = join(scratch, "new-fixed");
      await verifyInstalledTarball(oldFixed, name, await install(oldFixed, old, cache, withDev));
      const newArchive = await install(newFixed, updated, cache, withDev);
      await verifyInstalledTarball(newFixed, name, newArchive);
      const oldBundle = await servedBundle(oldFixed);
      const newBundle = await servedBundle(newFixed);
      assert.match(oldBundle, /old-release/);
      assert.match(newBundle, /new-release/);
      assert.doesNotMatch(newBundle, /old-release/);
      const privateFile = join(newFixed, "node_modules", name, "dist/private.js");
      await rm(privateFile);
      await Bun.write(privateFile, 'export const value = "bad-release";');
      await assert.rejects(verifyInstalledTarball(newFixed, name, newArchive), /Packed member digest mismatch: .*\/private\.js/);
      await rm(privateFile);
      await symlink("index.js", privateFile);
      await assert.rejects(verifyInstalledTarball(newFixed, name, newArchive), /Expected regular installed file: .*\/private\.js/);
    });
  }, 20_000);
}

test("archive validation rejects nonregular or unexpected paths before staging", async () => {
  await scratchTest(async (scratch) => {
    const source = join(scratch, "unsafe.tgz");
    const pkg = join(scratch, "package");
    await mkdir(pkg);
    await symlink("package.json", join(pkg, "README.md"));
    capture(["tar", "-czf", source, "package/README.md"], scratch);
    await assert.rejects(stagePackedTarball(scratch, source), /Unsafe or duplicate packed member/);
    await Bun.write(source, await new Bun.Archive({ "package/dist/nested/bad.js": "bad" }, { compress: "gzip" }).bytes());
    await assert.rejects(stagePackedTarball(scratch, source), /Unsafe or duplicate packed member/);
  });
});
