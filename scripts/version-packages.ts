import { deepStrictEqual, ok } from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { candidateVersion } from "./candidate-version.js";
import { verifyPackages } from "./inventory.js";
import { foundationManifest, record } from "./policy.js";
import { run } from "./process.js";

const group = ["contracts", "core", "loader-mf", "source-http"];
const names = group.map((name) => `@pylons/${name}`);
const initialVersion: string = "0.1.0-rc.1";
const initialVersions = Object.fromEntries(names.map((name) => [name, initialVersion]));
const pre = ".changeset/pre.json";
const candidate = "scripts/candidate-version.ts";
const cli = resolve("node_modules/@changesets/cli");
const next = `0.1.0-rc.${BigInt(candidateVersion.slice("0.1.0-rc.".length)) + 1n}`;

function text(path: string): string {
  return readFileSync(path, "utf8");
}

function checkConfig(): void {
  deepStrictEqual(JSON.parse(text(".changeset/config.json")), {
    $schema: "https://unpkg.com/@changesets/config@3.1.1/schema.json",
    changelog: "@changesets/cli/changelog",
    commit: false,
    fixed: [names],
    privatePackages: { version: false, tag: false },
    linked: [],
    access: "public",
    baseBranch: "develop",
    updateInternalDependencies: "patch",
    ignore: [],
  });
  const installed = record(JSON.parse(text(join(cli, "package.json"))));
  ok(installed.name === "@changesets/cli" && installed.version === foundationManifest.devDependencies["@changesets/cli"], "Expected pinned Changesets CLI");
}

export function consumed(value: unknown, ids: string[]): string[] {
  const state = record(value);
  const applied = state.changesets;
  ok(Array.isArray(applied) && applied.every((id: unknown) => typeof id === "string" && ids.includes(id)), "Missing prerelease entry");
  ok(new Set(applied).size === applied.length, "Duplicate prerelease entry");
  deepStrictEqual(state, { mode: "pre", tag: "rc", initialVersions, changesets: applied });
  return applied.sort();
}

function inputs(entries: string[]): string[] {
  const files = ["package.json", "bun.lock", ...foundationManifest.workspaces.map((dir) => `${dir}/package.json`)];
  for (const name of group) {
    const log = `packages/${name}/CHANGELOG.md`;
    if (existsSync(log)) files.push(log);
  }
  return files.concat(entries.map((name) => `.changeset/${name}`));
}

export function checkLock(before: string, lock: string): void {
  const pin = JSON.stringify(candidateVersion);
  ok(before.split(pin).length === 8, "Expected four workspace versions and three exact sibling pins");
  deepStrictEqual(Bun.JSONC.parse(lock), Bun.JSONC.parse(before.replaceAll(pin, JSON.stringify(next))));
}

function lockfile(dir: string): string {
  const install = [process.execPath, "install", "--ignore-scripts", "--lockfile-only"];
  // Bun 1.4.2 refreshes workspace versions first and exact sibling edges on a second pass.
  run([...install, "--prefer-offline"], dir);
  run([...install, "--prefer-offline"], dir);
  const path = join(dir, "bun.lock");
  const lock = text(path);
  checkLock(text("bun.lock"), lock);
  run([...install, "--offline", "--frozen-lockfile"], dir);
  deepStrictEqual(text(path), lock);
  return lock;
}

export function checkedManifest(original: string, generated: string): string {
  const expected = original.replaceAll(JSON.stringify(candidateVersion), JSON.stringify(next));
  deepStrictEqual(JSON.parse(generated), JSON.parse(expected));
  return expected;
}

export function checkedReadme(name: string, original: string): string {
  const claims = [name === "contracts" ? "Version " : "Release candidate "];
  if (name === "core") claims.push("`@pylons/contracts` pinned to ");
  if (name === "source-http") claims.push("`@pylons/contracts` ");
  if (name === "loader-mf") claims.push("`@pylons/contracts` at\n");
  let updated = original;
  for (const prefix of claims) {
    const claim = `${prefix}**${candidateVersion}**`;
    ok(original.split(claim).length === 2, `Missing or ambiguous README claim: ${name}`);
    updated = updated.replace(claim, `${prefix}**${next}**`);
  }
  return updated;
}

function outputs(dir: string, files: string[], ids: string[]): Map<string, string> {
  deepStrictEqual(consumed(JSON.parse(text(join(dir, pre))), ids), ids);
  const changes = new Map([[pre, text(join(dir, pre))]]);
  for (const name of group) {
    const manifest = `packages/${name}/package.json`;
    const log = `packages/${name}/CHANGELOG.md`;
    const expected = checkedManifest(text(manifest), text(join(dir, manifest)));
    const changelog = text(join(dir, log));
    ok(changelog.startsWith(`# @pylons/${name}\n\n## ${next}\n`), `Missing candidate changelog: ${log}`);
    changes.set(manifest, expected);
    changes.set(log, changelog);
    const readme = `packages/${name}/README.md`;
    changes.set(readme, checkedReadme(name, text(readme)));
  }
  changes.set("bun.lock", lockfile(dir));
  for (const path of files) {
    if (!changes.has(path)) deepStrictEqual(text(join(dir, path)), text(path), `Unexpected drift: ${path}`);
  }
  const source = text(candidate);
  const declaration = `export const candidateVersion = "${candidateVersion}";`;
  ok(source.startsWith(`${declaration}\n`) && next.length <= 64, "Invalid candidate declaration");
  changes.set(candidate, source.replace(declaration, `export const candidateVersion = "${next}";`));
  return changes;
}

async function versionPackages(): Promise<void> {
  ok(Bun.version === "1.4.2" && process.argv.length === 2, "Use Bun 1.4.2 without version arguments");
  await verifyPackages(".");
  checkConfig();
  const entries = readdirSync(".changeset");
  const files = inputs(entries);
  ok(
    files.every((path) => existsSync(path)),
    "Missing workspace or version input",
  );
  const ids = entries
    .filter((file) => file !== "README.md" && file.endsWith(".md"))
    .map((file) => file.slice(0, -3))
    .sort();
  const applied = consumed(JSON.parse(text(pre)), ids);
  ok((candidateVersion === initialVersion) === (applied.length === 0), "Prerelease history does not match candidate");
  if (applied.length === ids.length) return;

  // Keep failed or out-of-policy CLI output out of the checkout.
  const dir = mkdtempSync(join(tmpdir(), "pylons-version-"));
  try {
    for (const path of files) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text(path));
    }
    run([process.execPath, join(cli, "bin.js"), "version"], dir);
    for (const [path, content] of outputs(dir, files, ids)) writeFileSync(path, content);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) await versionPackages();
