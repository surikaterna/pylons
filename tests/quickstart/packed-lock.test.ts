import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { installFromCache } from "./packed-cache.js";
import { consumerLock } from "./packed-lock.js";

const integrity = `sha512-${Buffer.alloc(64).toString("base64")}`;
const contracts = {
  path: "./tarballs/pylons-contracts-0.0.0.tgz",
  version: "0.0.0",
  integrity,
  manifest: { name: "@pylons/contracts", version: "0.0.0" },
};
const tarballs = { "@pylons/contracts": contracts };
const packedRecord = [`@pylons/contracts@${contracts.path}`, {}, integrity];
const native = ["native@1.2.3", "", { os: "darwin" }, integrity];
const nested = ["@scope/child@1.1.0", "", {}, integrity];
const browser = ["browser@1.0.0", "", {}, integrity];
const vite = [
  "vite@5.4.21",
  "",
  {
    dependencies: { "@scope/child": "^1.0.0" },
    optionalDependencies: { native: "^1.0.0" },
    peerDependencies: { "optional-unrelated": "*" },
    optionalPeers: ["optional-unrelated"],
  },
  integrity,
];
const source = {
  lockfileVersion: 2,
  configVersion: 1,
  packages: {
    "@pylons/contracts": ["@pylons/contracts@workspace:packages/contracts"],
    browser,
    vite,
    "vite/@scope/child": nested,
    "@scope/child": ["@scope/child@2.0.0", "", {}, integrity],
    native,
    "optional-unrelated": ["optional-unrelated@3.0.0", "", {}, integrity],
  },
};

test("projects exact workspace resolutions, retaining nested and platform optional records only when reachable", () => {
  const normal = consumerLock(source, { browser: "1.0.0" }, {}, tarballs);
  assert.deepEqual(normal.lock.packages, { "@pylons/contracts": packedRecord, browser });
  assert.deepEqual(normal.registryResolutions, ["browser@1.0.0"]);
  assert.equal(Object.hasOwn(normal.manifest, "devDependencies"), false);
  const dev = consumerLock(source, { browser: "1.0.0" }, { vite: "5.4.21" }, tarballs);
  assert.deepEqual(dev.lock.packages, { "@pylons/contracts": packedRecord, browser, vite, "vite/@scope/child": nested, native });
  assert.deepEqual(dev.manifest.devDependencies, { vite: "5.4.21" });
  assert.deepEqual(dev.registryResolutions.sort(), ["@scope/child@1.1.0", "browser@1.0.0", "native@1.2.3", "vite@5.4.21"]);
});

test("rejects a missing optional lock resolution, invalid integrity or stale range instead of resolving again", () => {
  const provision = (native: unknown) =>
    consumerLock({ ...source, packages: { ...source.packages, native } }, { browser: "1.0.0" }, { vite: "5.4.21" }, tarballs);
  assert.throws(() => provision(undefined), /Missing registry lock record for native/);
  assert.throws(() => provision(["native@1.2.3", "", {}, "invalid"]), /Missing SHA-512 integrity for native/);
  assert.throws(() => provision(["native@2.0.0", "", {}, integrity]), /expected \^1\.0\.0/);
});

async function expectInstallFailure(manifest: object, lock: object, diagnostic: RegExp) {
  const cwd = await mkdtemp("/tmp/opencode/pylons-packed-lock-test-");
  try {
    const lockPath = join(cwd, "bun.lock");
    const frozen = JSON.stringify(lock);
    await Bun.write(join(cwd, "fixture/package.json"), JSON.stringify({ name: "@pylons/contracts", version: "0.0.0" }));
    await Bun.write(lockPath, frozen);
    await Bun.write(join(cwd, "package.json"), JSON.stringify(manifest));
    const result = installFromCache(cwd, join(cwd, "cache"), 5000);
    assert.equal(result.exitCode, 1, result.stderr.toString());
    assert.match(result.stderr.toString(), diagnostic);
    assert.equal(await Bun.file(lockPath).text(), frozen);
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
}

test("the real frozen offline install refuses an unlocked local dependency", async () => {
  const root = { name: "packed-title-editor" };
  await expectInstallFailure(
    { ...root, dependencies: { "@pylons/contracts": "file:./fixture" } },
    { lockfileVersion: 2, configVersion: 1, workspaces: { "": root }, packages: {} },
    /lockfile had changes, but lockfile is frozen/,
  );
});

test("the real frozen offline install refuses an empty cache even with authoritative metadata", async () => {
  const workspace: unknown = Bun.JSONC.parse(await Bun.file(join(import.meta.dir, "../../bun.lock")).text());
  const { lock } = consumerLock(workspace, { "playwright-core": "1.63.0" }, {}, tarballs);
  const manifest = { name: "packed-title-editor", dependencies: { "playwright-core": "1.63.0" } };
  await expectInstallFailure(
    manifest,
    {
      lockfileVersion: lock.lockfileVersion,
      configVersion: lock.configVersion,
      workspaces: { "": manifest },
      packages: { "playwright-core": lock.packages["playwright-core"] },
    },
    /offline.*cache/i,
  );
});
