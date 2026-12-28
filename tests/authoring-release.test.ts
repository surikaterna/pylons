import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { candidateVersion } from "../scripts/candidate-version.js";
import { checkApprovedVersions } from "../scripts/ci/rc-release-approval.js";
import { verifyPackages } from "../scripts/inventory.js";
import { foundationManifest, record, validateManifest } from "../scripts/policy.js";
import { checkedManifest, consumed } from "../scripts/version-packages.js";

const published = ["@pylons/contracts", "@pylons/core", "@pylons/loader-mf", "@pylons/source-http"];

test("root pack tests pass on the next Contracts candidate while the private builder rejects it", async () => {
  const scratch = await mkdtemp("/var/tmp/pylons-authoring-next-");
  try {
    for (const path of [
      "tests/authoring/pack.test.ts",
      "scripts/pack-authoring.ts",
      "packages/authoring/manifest.json",
      "packages/authoring/src/source.ts",
      "node_modules/typescript/package.json",
      "node_modules/typescript/lib/typescript.js",
    ]) {
      await cp(path, join(scratch, path));
    }
    const original = await Bun.file("packages/contracts/package.json").text();
    const next = `0.1.0-rc.${BigInt(candidateVersion.slice("0.1.0-rc.".length)) + 1n}`;
    const generated = checkedManifest(original, original.replaceAll(JSON.stringify(candidateVersion), JSON.stringify(next)));
    const contracts = join(scratch, "node_modules/@pylons/contracts");
    await mkdir(contracts, { recursive: true });
    await writeFile(join(contracts, "package.json"), generated);
    const probe = `import assert from "node:assert/strict";
      import { withAuthoringPack } from "./scripts/pack-authoring.ts";
      await assert.rejects(withAuthoringPack(() => {}), { message: "Expected installed version @pylons/contracts@0.1.0-rc.2" });`;
    execFileSync(process.execPath, ["--no-install", "-e", probe], { cwd: scratch });
    execFileSync(process.execPath, ["test", "--no-install", "tests/authoring/pack.test.ts"], { cwd: scratch });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 30000);

test("authoring stays outside the workspace even with a private package.json", async () => {
  const root = record(await Bun.file("package.json").json());
  validateManifest(root);
  const lock = record(Bun.JSONC.parse(await Bun.file("bun.lock").text()));
  const locked = Object.keys(record(lock.workspaces)).sort();
  expect(locked).toEqual(["", ...foundationManifest.workspaces].sort());
  expect(locked).not.toContain("packages/authoring");
  const workspaces = [...foundationManifest.workspaces, "packages/authoring"];
  expect(() => validateManifest({ ...root, workspaces })).toThrow("Only exact approved workspaces");

  const scratch = await mkdtemp(join(tmpdir(), "pylons-authoring-inventory-"));
  try {
    await writeFile(join(scratch, "package.json"), JSON.stringify(root));
    await mkdir(join(scratch, "packages/authoring"), { recursive: true });
    await writeFile(join(scratch, "packages/authoring/package.json"), await Bun.file("packages/authoring/manifest.json").text());
    await expect(verifyPackages(scratch)).rejects.toThrow("Unexpected package manifest");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("authoring cannot join the fixed prerelease group or RC approval as a fifth package", async () => {
  const config = record(await Bun.file(".changeset/config.json").json());
  expect(config.fixed).toEqual([published]);
  const pre = record(await Bun.file(".changeset/pre.json").json());
  const versions = record(pre.initialVersions);
  expect(Object.keys(versions).sort()).toEqual(published);
  const state = { ...pre, changesets: [] };
  expect(consumed(state, [])).toEqual([]);
  expect(() => consumed({ ...state, initialVersions: { ...versions, "@pylons/authoring": versions["@pylons/core"] } }, [])).toThrow();

  const approval = published.map((name) => `${name}@${candidateVersion}`).join(" ");
  const read = (directory: string): Promise<unknown> => Bun.file(`packages/${directory}/package.json`).json();
  await expect(checkApprovedVersions(approval, read)).resolves.toBe(candidateVersion);
  await expect(checkApprovedVersions(`${approval} @pylons/authoring@${candidateVersion}`, read)).rejects.toThrow("exactly four distinct");
});
