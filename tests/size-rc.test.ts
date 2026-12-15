import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { candidateVersion } from "../scripts/candidate-version.js";
import { capture } from "../scripts/pack-check.js";
import { installSizeConsumer, readSizeManifests } from "../scripts/size-install.js";
import { measuredPackages, parseSizeVersion, verifySizePackage } from "../scripts/size-profile.js";
import { reportSizeRepeats } from "../scripts/size-receipt.js";
import { stagePackedTarball } from "./quickstart/packed-members.js";

const target = { profile: "candidate", version: candidateVersion } as const;
const entry = (file: string) => ({ types: `./dist/${file}.d.ts`, import: `./dist/${file}.js` });
type Fixture = { name: string; version: string; exports: Record<string, ReturnType<typeof entry>>; dependencies?: Readonly<Record<string, string>> };
const contracts = { name: "@pylons/contracts", version: target.version, exports: { ".": entry("index") } };
const coreDeps = { [contracts.name]: target.version };
const core = { ...contracts, name: "@pylons/core", dependencies: coreDeps, exports: { ".": entry("index"), "./local-debug": entry("local-debug") } };
const source = { ...core, name: "@pylons/source-http", exports: { ".": entry("index"), "./fetch": entry("fetch") } };
const loader = {
  ...core,
  name: "@pylons/loader-mf",
  exports: { "./browser": entry("browser"), "./server": entry("server") },
  dependencies: { ...coreDeps, "@module-federation/runtime": "2.9.0", "@module-federation/sdk": "2.9.0" },
};

test("only RC0/RC1 replay and the current pin are allowed, confined to the candidate profile", () => {
  const releaseVersions = ["0.1.0-rc.0", "0.1.0-rc.1", target.version] as const;
  for (const profile of ["historical-zod-baseline", "lean-baseline", "candidate"] as const) {
    expect(parseSizeVersion(profile, "0.0.0")).toBe("0.0.0");
    for (const invalid of [undefined, "0.1.0", `^${candidateVersion}`, `${candidateVersion}0`]) {
      expect(() => parseSizeVersion(profile, invalid)).toThrow("unsupported size version");
    }
    for (const version of releaseVersions) {
      if (profile === "candidate") expect(parseSizeVersion(profile, version)).toBe(version);
      else expect(() => parseSizeVersion(profile, version)).toThrow("unsupported size version");
    }
  }
});

test("the profile independently rejects wrong local identity, nonexact edges and vendor drift", () => {
  expect(verifySizePackage(core, "core", target)).toEqual(coreDeps);
  expect(() => verifySizePackage(source, "core", target)).toThrow("unexpected manifest name");
  expect(() => verifySizePackage({ ...core, version: "0.0.0" }, "core", target)).toThrow("expected manifest version");
  for (const range of [undefined, "0.0.0", "0.1.0-rc.0", `^${candidateVersion}`, "workspace:*", "file:../contracts"]) {
    expect(() => verifySizePackage({ ...source, dependencies: { [contracts.name]: range } }, "source-http", target)).toThrow("unexpected runtime dependencies");
  }
  expect(() => verifySizePackage({ ...loader, dependencies: { ...loader.dependencies, "@module-federation/sdk": "2.9.1" } }, "loader-mf", target)).toThrow(
    "unexpected runtime dependencies",
  );
  expect(() => verifySizePackage({ ...contracts, dependencies: { zod: "3.25.76" } }, "contracts", target)).toThrow("unexpected runtime dependencies");
  expect(() => verifySizePackage({ ...source, optionalDependencies: { zod: "3.25.76" } }, "source-http", target)).toThrow("unsupported optionalDependencies");
});

async function pack(cwd: string, tarballs: string, manifest: Fixture, missing?: string) {
  await Bun.write(join(cwd, "package.json"), JSON.stringify({ ...manifest, files: ["dist"] }));
  for (const { import: js, types } of Object.values(manifest.exports)) {
    if (js !== missing) await Bun.write(join(cwd, js), "export const example = 1;");
    if (types !== missing) await Bun.write(join(cwd, types), "export declare const example: 1;");
  }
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
    for (const [kind, missing] of Object.entries(source.exports["./fetch"])) {
      await pack(join(scratch, `fixture-${kind}`), tarballs, source, missing);
      await expect(installSizeConsumer(join(scratch, `missing-${kind}`), tarballs, lock, target, manifests)).rejects.toThrow(
        `source-http export ./fetch: missing packed target ${missing}`,
      );
      await rm(httpArchive);
    }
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
