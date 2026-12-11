import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { capture } from "../scripts/pack-check.js";
import { installSizeConsumer, readSizeManifests } from "../scripts/size-install.js";
import { measuredPackages, parseSizeVersion, verifySizePackage } from "../scripts/size-profile.js";
import { reportSizeRepeats } from "../scripts/size-receipt.js";
import { stagePackedTarball } from "./quickstart/packed-members.js";

const target = { profile: "candidate", version: "0.1.0-rc.0" } as const;
const contracts = { name: "@pylons/contracts", version: target.version };
const coreDeps = { [contracts.name]: target.version };
const core = { name: "@pylons/core", version: target.version, dependencies: coreDeps };
const source = { ...core, name: "@pylons/source-http" };
const loader = {
  ...core,
  name: "@pylons/loader-mf",
  dependencies: { ...coreDeps, "@module-federation/runtime": "2.9.0", "@module-federation/sdk": "2.9.0" },
};

test("the RC version must be explicit, exact and confined to the candidate profile", () => {
  expect(parseSizeVersion("candidate", target.version)).toBe(target.version);
  for (const profile of ["historical-zod-baseline", "lean-baseline", "candidate"] as const) {
    expect(parseSizeVersion(profile, "0.0.0")).toBe("0.0.0");
    for (const invalid of [undefined, "0.1.0", "^0.1.0-rc.0", "0.1.0-rc.1"]) {
      expect(() => parseSizeVersion(profile, invalid)).toThrow("unsupported size version");
    }
    if (profile !== "candidate") expect(() => parseSizeVersion(profile, target.version)).toThrow("unsupported size version");
  }
});

test("the profile independently rejects wrong local identity, nonexact edges and vendor drift", () => {
  expect(verifySizePackage(core, "core", target)).toEqual(coreDeps);
  expect(() => verifySizePackage(source, "core", target)).toThrow("unexpected manifest name");
  expect(() => verifySizePackage({ ...core, version: "0.0.0" }, "core", target)).toThrow("expected manifest version");
  for (const range of [undefined, "0.0.0", "^0.1.0-rc.0", "workspace:*", "file:../contracts"]) {
    expect(() => verifySizePackage({ ...source, dependencies: { [contracts.name]: range } }, "source-http", target)).toThrow("unexpected runtime dependencies");
  }
  expect(() => verifySizePackage({ ...loader, dependencies: { ...loader.dependencies, "@module-federation/sdk": "2.9.1" } }, "loader-mf", target)).toThrow(
    "unexpected runtime dependencies",
  );
  expect(() => verifySizePackage({ ...contracts, dependencies: { zod: "3.25.76" } }, "contracts", target)).toThrow("unexpected runtime dependencies");
  expect(() => verifySizePackage({ ...source, optionalDependencies: { zod: "3.25.76" } }, "source-http", target)).toThrow("unsupported optionalDependencies");
});

async function pack(cwd: string, tarballs: string, manifest: typeof contracts & { dependencies?: Readonly<Record<string, string>> }) {
  await Bun.write(join(cwd, "package.json"), JSON.stringify({ ...manifest, files: ["dist"] }));
  await Bun.write(join(cwd, "dist/index.js"), "export const example = 1;");
  capture([process.execPath, "pm", "pack", "--destination", tarballs], cwd);
}

test("all four exact RC archives are checked, including the uninstalled HTTP source", async () => {
  const scratch = await mkdtemp("/tmp/opencode/pylons-size-rc-");
  try {
    const tarballs = join(scratch, "packed");
    await mkdir(tarballs);
    for (const manifest of [contracts, core, source, loader]) await pack(join(scratch, "packages", manifest.name.slice("@pylons/".length)), tarballs, manifest);
    const manifests = await readSizeManifests(scratch, target);
    const lock: unknown = Bun.JSONC.parse(await Bun.file(join(import.meta.dir, "../bun.lock")).text());
    const consumer = join(scratch, "valid");
    const staged = await installSizeConsumer(consumer, tarballs, lock, target, manifests);
    expect(staged.files.map(({ name }) => name)).toEqual([...measuredPackages]);
    expect(staged.verified.map(({ name }) => name)).toEqual([contracts.name, core.name, loader.name]);
    expect(await Bun.file(join(consumer, "node_modules", core.name, "package.json")).json()).toMatchObject(core);

    const httpArchive = join(tarballs, `pylons-source-http-${target.version}.tgz`);
    await expect(stagePackedTarball(consumer, httpArchive)).rejects.toThrow("Expected version 0.0.0");
    await expect(stagePackedTarball(consumer, httpArchive, core)).rejects.toThrow(`Expected package ${core.name}`);
    const mislabeled = join(tarballs, "pylons-source-http-0.0.0.tgz");
    await rename(httpArchive, mislabeled);
    await expect(installSizeConsumer(join(scratch, "wrong-filename"), tarballs, lock, target, manifests)).rejects.toThrow("archive inventory");
    await rm(mislabeled);
    await pack(join(scratch, "replacement"), tarballs, { ...source, dependencies: { [contracts.name]: "0.0.0" } });
    await expect(installSizeConsumer(join(scratch, "wrong-manifest"), tarballs, lock, target, manifests)).rejects.toThrow(
      "Packed manifest does not match archived package: source-http",
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 20_000);

test("matching local receipts with the old version cannot attest to the RC", () => {
  const sha256 = "a".repeat(64);
  const measured = { sha256, bytes: 1, code: 1 };
  const packed = {
    files: measuredPackages.map((name) => ({ name, ...measured })),
    verified: [contracts, core, loader].map(({ name }) => ({ name, path: `./tarballs/${sha256}.tgz`, verifiedMembers: 2 })),
    consumerLockSha256: sha256,
    registryResolutions: ["error-codes", "runtime", "runtime-core", "sdk"].map((name) => `@module-federation/${name}@2.9.0`),
  };
  const measurements = {
    installed: [{ name: contracts.name, version: "0.0.0", dependencies: {} }],
    imports: [],
    bundles: {},
    editor: {},
    remotes: {},
  };
  const json = JSON.stringify({ workspaceLockSha256: sha256, packed, measurements });
  const records: unknown[] = [];
  expect(() => reportSizeRepeats({ side: "after", revision: "rc", ...target }, [json, json], (record) => records.push(record))).toThrow(
    "measurements.installed: unexpected package or version",
  );
  expect(records).toEqual([]);
});
