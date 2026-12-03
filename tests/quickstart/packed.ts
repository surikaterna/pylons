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

async function installPacked(cwd: string) {
  const dependencies: Record<string, string> = { "playwright-core": "1.63.0" };
  await mkdir(join(cwd, "tarballs"));
  for (const { name } of packages) {
    capture([process.execPath, "pm", "pack", "--destination", join(cwd, "tarballs")], join(root, "packages", name));
    dependencies[`@pylons/${name}`] = `./tarballs/pylons-${name}-0.0.0.tgz`;
  }
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({
      name: "packed-title-editor",
      private: true,
      type: "module",
      dependencies,
      overrides: { "@pylons/contracts": dependencies["@pylons/contracts"] },
    }),
  );
  run([process.execPath, "install", "--ignore-scripts"], cwd);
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
  for (const name of ["cold-browser.ts", "install-browser.ts"]) {
    await copyFile(join(root, "tests/quickstart", name), join(tests, name));
  }
}

async function stageUpdate(cwd: string) {
  const app = join(root, example);
  const declaration = join(app, "author/title-case/title-case.package.json");
  const output = join(cwd, "title-case-release");
  const artifact = await buildRemote(join(app, "author/title-case/handler.ts"), output, "title-case.js", "example_title_case");
  const update = join(cwd, "update");
  await cp(join(app, "install-with-title-case"), update, { recursive: true });
  await copyFile(declaration, join(update, "title-case.package.json"));
  await copyFile(artifact, join(update, "title-case.js"));
  await rm(output, { recursive: true });
  return update;
}

function runBrowser(cwd: string, script: string, ...args: string[]) {
  // Only this consumer's loopback exists; other sessions' Vite/devhost are not reachable.
  run(
    [
      "unshare",
      "-Urn",
      "sh",
      "-ec",
      'ip link set lo up; test "$(ip -o link show | wc -l)" -eq 1; exec "$@"',
      "packed-title-editor",
      process.execPath,
      `tests/quickstart/${script}`,
      ...args,
    ],
    cwd,
  );
}

if (Bun.version !== "1.4.2") throw new Error("Use pinned Bun 1.4.2");
const cwd = await mkdtemp("/tmp/opencode/pylons-packed-title-");
try {
  const install = await materializeInstall(cwd, await buildAuthor(cwd));
  await Promise.all(["author-stage", "artifact"].map((directory) => rm(join(cwd, directory), { recursive: true })));
  const comparison = join(cwd, "comparison");
  await cp(install, comparison, { recursive: true });
  const update = await stageUpdate(cwd);
  await installPacked(cwd);
  await copyApp(cwd);
  runBrowser(cwd, "install-browser.ts", comparison, update);
  runBrowser(cwd, "cold-browser.ts", install);
} finally {
  await rm(cwd, { recursive: true, force: true });
}
