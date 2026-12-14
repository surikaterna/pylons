import assert from "node:assert/strict";
import { copyFile, cp, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { buildAuthor } from "../../examples/host-plugin-quickstart/build-author.js";
import { materializeInstall } from "../../examples/host-plugin-quickstart/materialize-install.js";
import { buildRemote } from "../../examples/host-plugin-quickstart/tools/build-remote.js";
import { capture } from "../../scripts/pack-check.js";
import { run } from "../../scripts/process.js";
import { preparePackageArchives, type ReleasePackage, releaseArchiveName, releasePackageIdentity } from "../../scripts/release-input.js";
import { installFromCache, stageRegistryCache } from "./packed-cache.js";
import { consumerLock } from "./packed-lock.js";
import { stagePackedTarball, verifyInstalledTarball } from "./packed-members.js";
import { type EditorObservation, fixedPinResult, type Mode, modes, states } from "./packed-pin.js";

const root = resolve(import.meta.dir, "../..");
const example = "examples/host-plugin-quickstart";
const packages: readonly { name: ReleasePackage; specifier: string; entry: string }[] = [
  { name: "contracts", specifier: "@pylons/contracts", entry: "index" },
  { name: "core", specifier: "@pylons/core", entry: "index" },
  { name: "loader-mf", specifier: "@pylons/loader-mf/browser", entry: "browser" },
];
const devTools = { "es-module-lexer": "2.3.2", vite: "5.4.21" };

async function packedTarballs(cwd: string, scratch: string) {
  await mkdir(join(cwd, "tarballs"), { recursive: true });
  const tarballs: Record<string, Awaited<ReturnType<typeof stagePackedTarball>>> = {};
  for (const { name } of packages) {
    const identity = releasePackageIdentity(name);
    tarballs[identity.name] = await stagePackedTarball(cwd, join(scratch, "tarballs", releaseArchiveName(name)), identity);
  }
  return tarballs;
}

async function verifyDevTools(cwd: string, withDev: boolean) {
  for (const [name, version] of Object.entries(devTools)) {
    const manifest = Bun.file(join(cwd, "node_modules", name, "package.json"));
    assert.equal(await manifest.exists(), withDev, `Expected ${name} presence: ${withDev}`);
    if (withDev) {
      const installed: unknown = await manifest.json();
      assert.ok(installed && typeof installed === "object" && "version" in installed);
      assert.equal(installed.version, version);
    }
  }
  console.log(JSON.stringify({ devTooling: withDev ? devTools : "absent", devLauncherEnabled: false }));
}

async function prepareConsumer(scratch: string, mode: Mode) {
  const cwd = join(scratch, mode);
  const withDev = mode === "with-dev-disabled";
  const tarballs = await packedTarballs(cwd, scratch);
  const workspaceLock: unknown = Bun.JSONC.parse(await Bun.file(join(root, "bun.lock")).text());
  const { manifest, lock, registryResolutions } = consumerLock(workspaceLock, { "playwright-core": "1.63.0" }, withDev ? devTools : {}, tarballs);
  const lockPath = join(cwd, "bun.lock");
  const frozen = `${JSON.stringify(lock, null, 2)}\n`;
  await writeFile(join(cwd, "package.json"), JSON.stringify(manifest));
  await writeFile(lockPath, frozen);
  const cache = join(cwd, "cache");
  await stageRegistryCache(cwd, cache, registryResolutions);
  const result = installFromCache(cwd, cache);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  assert.equal(result.exitCode, 0, "Frozen offline packed install failed");
  assert.equal(await Bun.file(lockPath).text(), frozen, "Packed install rewrote its seeded lock");
  await verifyPacked(cwd, tarballs);
  console.log(JSON.stringify({ event: "packed-provisioned", mode, lockRecords: Object.keys(lock.packages).sort() }));
  await verifyDevTools(cwd, withDev);
  await copyApp(cwd);
  if (withDev) await cp(join(root, example, "dev"), join(cwd, example, "dev"), { recursive: true });
  return cwd;
}

async function verifyPacked(cwd: string, tarballs: Awaited<ReturnType<typeof packedTarballs>>) {
  for (const { name, specifier, entry } of packages) {
    const archive = tarballs[`@pylons/${name}`];
    assert.ok(archive);
    await verifyInstalledTarball(cwd, `@pylons/${name}`, archive);
    const expected = join(cwd, "node_modules/@pylons", name, "dist", `${entry}.js`);
    const resolved = capture([process.execPath, "-e", `console.log(import.meta.resolve(${JSON.stringify(specifier)}))`], cwd).trim();
    assert.equal(Bun.fileURLToPath(resolved), expected);
    assert.equal(await realpath(expected), expected);
    console.log(JSON.stringify({ specifier, resolved, tarball: archive.path, sha256: archive.sha256, verifiedMembers: archive.members.size }));
  }
}

async function copyApp(cwd: string) {
  const app = join(cwd, example);
  const tests = join(cwd, "tests/quickstart");
  await mkdir(app, { recursive: true });
  await mkdir(tests, { recursive: true });
  for (const file of await readdir(join(root, example), { withFileTypes: true })) {
    if (!file.isFile() || !/\.(ts|html)$/.test(file.name) || ["run.ts", "build-author.ts", "materialize-install.ts"].includes(file.name)) continue;
    await copyFile(join(root, example, file.name), join(app, file.name));
  }
  for (const name of [
    "bundle-inputs.ts",
    "cold-browser.ts",
    "install-browser.ts",
    "selection-browser.ts",
    "session-browser.ts",
    "revoke-browser.ts",
    "live-install-browser.ts",
    "mapping-browser.ts",
  ]) {
    await copyFile(join(root, "tests/quickstart", name), join(tests, name));
  }
}

async function compareInstalls(cwd: string, install: string, update: string, mode: Mode) {
  console.log(JSON.stringify({ event: "matrix-start", mode }));
  const comparison = join(cwd, "slug-first");
  await cp(install, comparison, { recursive: true });
  runBrowser(cwd, "install-browser.ts", comparison, update, join(cwd, "title-case-first"));
  console.log(JSON.stringify({ event: "matrix-pass", mode }));
}

async function stageUpdate(cwd: string) {
  const app = join(root, example);
  const declaration = join(app, "author/title-case/package.json");
  const output = join(cwd, "title-case-release");
  const artifact = await buildRemote(join(app, "author/title-case/handler.ts"), output, "title-case.js", "example_title_case");
  const update = join(cwd, "update");
  await cp(join(app, "install-with-title-case"), update, { recursive: true });
  await copyFile(declaration, join(update, "title-case.package.json"));
  await copyFile(artifact, join(update, "title-case.js"));
  await rm(output, { recursive: true });
  return update;
}

function browserCommand(script: string, args: readonly string[]) {
  // Only this consumer's loopback exists; other sessions' Vite/devhost are not reachable.
  return [
    "unshare",
    "-Urn",
    "sh",
    "-ec",
    'ip link set lo up; test "$(ip -o link show | wc -l)" -eq 1; exec "$@"',
    "packed-title-editor",
    process.execPath,
    `tests/quickstart/${script}`,
    ...args,
  ];
}

function runBrowser(cwd: string, script: string, ...args: string[]) {
  run(browserCommand(script, args), cwd);
}

function runIdleBrowser(cwd: string, install: string) {
  // The actual 65-second idle is scoped to this probe, not the shared process runner.
  const result = Bun.spawnSync(browserCommand("session-browser.ts", [install]), {
    cwd,
    stdout: "inherit",
    stderr: "inherit",
    timeout: 110_000,
  });
  assert.equal(result.exitCode, 0, "Packed idle Chromium probe failed");
}

export async function withPackedInstall(exercise: (cwd: string, install: string, update: string) => Promise<void>, args: readonly string[] = []) {
  if (Bun.version !== "1.4.2") throw new Error("Use pinned Bun 1.4.2");
  const scratch = await mkdtemp("/tmp/opencode/pylons-packed-title-");
  try {
    const archiveDir = join(scratch, "tarballs");
    await mkdir(archiveDir);
    await preparePackageArchives(
      root,
      archiveDir,
      packages.map(({ name }) => name),
      args,
    );
    const install = await materializeInstall(scratch, await buildAuthor(scratch));
    await Promise.all(["author-stage", "artifact"].map((directory) => rm(join(scratch, directory), { recursive: true })));
    const update = await stageUpdate(scratch);
    await exercise(await prepareConsumer(scratch, "without-dev"), install, update);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function exerciseLifetime(cwd: string, install: string, update: string) {
  const cold = join(cwd, "cold");
  await cp(install, cold, { recursive: true });
  runBrowser(cwd, "cold-browser.ts", cold);
  const both = join(cwd, "live");
  await cp(install, both, { recursive: true });
  runBrowser(cwd, "live-install-browser.ts", both, update);
  runBrowser(cwd, "mapping-browser.ts", both, join(cwd, "mapping"));
  runBrowser(cwd, "selection-browser.ts", both, join(cwd, "selection"));
  runBrowser(cwd, "revoke-browser.ts", both, join(cwd, "revoke"));
  runIdleBrowser(cwd, both);
}

async function collectEditorEvidence(scratch: string, mode: Mode, observations: EditorObservation[]) {
  for (const state of states) {
    const file = Bun.file(join(scratch, mode, "editor-evidence", `${state}.js`));
    if (!(await file.exists())) continue;
    const bytes = await file.bytes();
    observations.push({ mode, state, bytes: bytes.length, sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") });
  }
}

async function qualifyPacked() {
  const observations: EditorObservation[] = [];
  try {
    const exercise = async (cwd: string, install: string, update: string) => {
      const scratch = dirname(cwd);
      const dev = await prepareConsumer(scratch, "with-dev-disabled");
      await compareInstalls(cwd, install, update, "without-dev");
      await compareInstalls(dev, install, update, "with-dev-disabled");
      console.log(JSON.stringify({ event: "lifetime-start" }));
      await exerciseLifetime(cwd, install, update);
      console.log(JSON.stringify({ event: "lifetime-pass" }));
      for (const mode of modes) await collectEditorEvidence(scratch, mode, observations);
      assert.equal(observations.length, modes.length * states.length, "Missing served editor observations");
      assert.equal(new Set(observations.map(({ sha256 }) => sha256)).size, 1, "Served editor bytes differ across modes or install states");
    };
    await withPackedInstall(exercise, process.argv.slice(2));
  } catch (error) {
    console.error("Packed provisioning, behavior or integrity failed:", error);
    console.log(JSON.stringify({ event: "packed-behavior", status: "fail" }));
    process.exitCode = 1;
    return;
  }
  const pin = fixedPinResult(observations);
  console.log(JSON.stringify({ event: "packed-behavior", status: "pass" }));
  console.log(JSON.stringify({ event: "packed-fixed-pin", ...pin }));
  if (pin.status !== "pass") process.exitCode = 1;
}

if (import.meta.main) await qualifyPacked();
