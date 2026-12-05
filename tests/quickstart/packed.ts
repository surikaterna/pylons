import assert from "node:assert/strict";
import { copyFile, cp, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { buildAuthor } from "../../examples/host-plugin-quickstart/build-author.js";
import { materializeInstall } from "../../examples/host-plugin-quickstart/materialize-install.js";
import { buildRemote } from "../../examples/host-plugin-quickstart/tools/build-remote.js";
import { capture } from "../../scripts/pack-check.js";
import { run } from "../../scripts/process.js";

const root = resolve(import.meta.dir, "../..");
const example = "examples/host-plugin-quickstart";
const packages = [
  { name: "contracts", specifier: "@pylons/contracts", entry: "index" },
  { name: "core", specifier: "@pylons/core", entry: "index" },
  { name: "loader-mf", specifier: "@pylons/loader-mf/browser", entry: "browser" },
];
const devTools = { "es-module-lexer": "2.3.2", vite: "5.4.21" };

function packedDependencies() {
  const dependencies: Record<string, string> = { "playwright-core": "1.63.0" };
  for (const { name } of packages) {
    dependencies[`@pylons/${name}`] = `./tarballs/pylons-${name}-0.0.0.tgz`;
  }
  return dependencies;
}

async function installPacked(cwd: string, withDev: boolean) {
  const dependencies = packedDependencies();
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({
      name: "packed-title-editor",
      private: true,
      type: "module",
      dependencies,
      ...(withDev ? { devDependencies: devTools } : {}),
      overrides: { "@pylons/contracts": dependencies["@pylons/contracts"] },
    }),
  );
  run([process.execPath, "install", "--ignore-scripts"], cwd);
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
  await verifyPacked(cwd, dependencies);
}

async function verifyPacked(cwd: string, dependencies: Readonly<Record<string, string>>) {
  for (const { name, specifier, entry } of packages) {
    const tarball = dependencies[`@pylons/${name}`] ?? "";
    const expected = join(cwd, "node_modules/@pylons", name, "dist", `${entry}.js`);
    const resolved = capture([process.execPath, "-e", `console.log(import.meta.resolve(${JSON.stringify(specifier)}))`], cwd).trim();
    assert.equal(Bun.fileURLToPath(resolved), expected);
    assert.equal(await realpath(expected), expected);
    assert.equal(await Bun.file(expected).text(), capture(["tar", "-xOf", tarball, `package/dist/${entry}.js`], cwd));
    const digest = new Bun.CryptoHasher("sha256").update(await Bun.file(join(cwd, tarball)).bytes()).digest("hex");
    console.log(JSON.stringify({ specifier, resolved, tarball, sha256: digest }));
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

async function compareInstalls(cwd: string, install: string, update: string, withDev: boolean) {
  const mode = withDev ? "with-dev-disabled" : "without-dev";
  const comparison = join(cwd, `${mode}-slug-first`);
  await cp(install, comparison, { recursive: true });
  runBrowser(cwd, "install-browser.ts", comparison, update, join(cwd, `${mode}-title-case-first`));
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

export async function withPackedInstall(exercise: (cwd: string, install: string, update: string) => Promise<void>) {
  if (Bun.version !== "1.4.2") throw new Error("Use pinned Bun 1.4.2");
  const cwd = await mkdtemp("/tmp/opencode/pylons-packed-title-");
  try {
    const install = await materializeInstall(cwd, await buildAuthor(cwd));
    await Promise.all(["author-stage", "artifact"].map((directory) => rm(join(cwd, directory), { recursive: true })));
    const update = await stageUpdate(cwd);
    await mkdir(join(cwd, "tarballs"));
    for (const { name } of packages) {
      capture([process.execPath, "pm", "pack", "--destination", join(cwd, "tarballs")], join(root, "packages", name));
    }
    await installPacked(cwd, false);
    await copyApp(cwd);
    await exercise(cwd, install, update);
  } finally {
    await rm(cwd, { recursive: true, force: true });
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

if (import.meta.main) {
  await withPackedInstall(async (cwd, install, update) => {
    await compareInstalls(cwd, install, update, false);
    await exerciseLifetime(cwd, install, update);
    await cp(join(root, example, "dev"), join(cwd, example, "dev"), { recursive: true });
    await installPacked(cwd, true);
    await compareInstalls(cwd, install, update, true);
  });
}
