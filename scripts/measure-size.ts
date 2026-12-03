import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { capture } from "./pack-check.js";
import { run } from "./process.js";

const root = resolve(import.meta.dir, "..");
const packages = ["contracts", "core", "source-http", "loader-mf"];
const example = "examples/host-plugin-quickstart";
const tools = [process.execPath, "node_modules/typescript/bin/tsc"];
const [before, after, extra] = process.argv.slice(2);
assert(before && after && !extra, "Usage: bun scripts/measure-size.ts <baseline revision> <candidate revision>");
assert.equal(Bun.version, "1.4.2");
const revisions = [before, after].map((revision) => capture(["git", "rev-parse", "--verify", `${revision}^{commit}`], root).trim());
const parent = await realpath(process.env.PYLONS_SIZE_SCRATCH ?? "/tmp/opencode");
const scratch = await mkdtemp(join(parent, "pylons-size-"));

async function checkout(revision: string, cwd: string) {
  const archive = join(cwd, "source.tar");
  run(["git", "archive", "--output", archive, revision], root);
  run(["tar", "-xf", archive], cwd);
  await rm(archive);
  run([process.execPath, "install", "--frozen-lockfile", "--ignore-scripts"], cwd);
  assert.equal(capture([...tools, "--version"], cwd).trim(), "Version 5.9.3");
}

async function pack(cwd: string, consumer: string) {
  const tarballs = join(consumer, "tarballs");
  await mkdir(tarballs, { recursive: true });
  for (const name of packages) {
    run([...tools, "--project", `packages/${name}/tsconfig.build.json`], cwd);
    capture([process.execPath, "pm", "pack", "--destination", tarballs], join(cwd, "packages", name));
  }
}

async function build(revision: string, label: string) {
  const cwd = join(scratch, `${label}-source`);
  const consumer = join(scratch, `${label}-consumer`);
  await mkdir(cwd);
  await checkout(revision, cwd);
  await pack(cwd, consumer);
  const install = join(consumer, "install");
  const [slug, title] = await prepareApp(cwd, consumer, install);
  await installPacked(consumer);
  const script = join(consumer, "size-consumer.ts");
  await copyFile(join(import.meta.dir, "size-consumer.ts"), script);
  await copyFile(join(import.meta.dir, "size-budget.ts"), join(consumer, "size-budget.ts"));
  return capture([process.execPath, script, install, slug, title, label.startsWith("after") ? "release" : "baseline"], consumer);
}

async function installPacked(consumer: string) {
  const tarball = (name: string) => `./tarballs/pylons-${name}-0.0.0.tgz`;
  const vendors = ["runtime", "runtime-core", "sdk", "error-codes"];
  await Bun.write(
    join(consumer, "package.json"),
    JSON.stringify({
      name: "pylons-size-consumer",
      private: true,
      type: "module",
      dependencies: Object.fromEntries(["contracts", "core", "loader-mf"].map((name) => [`@pylons/${name}`, tarball(name)])),
      overrides: { ...Object.fromEntries(vendors.map((name) => [`@module-federation/${name}`, "2.9.0"])), "@pylons/contracts": tarball("contracts") },
    }),
  );
  capture([process.execPath, "install", "--production", "--ignore-scripts"], consumer);
}

async function prepareApp(cwd: string, consumer: string, install: string) {
  const app = join(cwd, example);
  // Use the revision's unchanged author pipeline, but serve only the ordinary app from the tarball install.
  await Bun.write(
    join(cwd, "prepare.ts"),
    `
import { buildAuthor } from "./${example}/build-author.js";
import { materializeInstall } from "./${example}/materialize-install.js";
import { buildRemote } from "./${example}/tools/build-remote.js";
const scratch = ${JSON.stringify(consumer)};
const slug = await buildAuthor(scratch);
await materializeInstall(scratch, slug);
await buildRemote("${example}/author/title-case/handler.ts", scratch + "/release", "title-case.js", "example_title_case");
`,
  );
  run([process.execPath, "prepare.ts"], cwd);
  const destination = join(consumer, example);
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(app, { withFileTypes: true })) {
    if (entry.isFile() && /\.(ts|html)$/.test(entry.name) && !["run.ts", "build-author.ts", "materialize-install.ts"].includes(entry.name))
      await copyFile(join(app, entry.name), join(destination, entry.name));
  }
  return [join(install, "artifacts/slugify-title.js"), join(consumer, "release/title-case.js")] as const;
}

try {
  console.log(
    JSON.stringify({
      revisions,
      bun: Bun.version,
      compiler: "5.9.3",
      gzip: capture(["gzip", "--version"], root).split("\n")[0],
      brotli: capture(["brotli", "--version"], root).trim(),
    }),
  );
  for (const [index, revision] of revisions.entries()) {
    const side = index === 0 ? "before" : "after";
    const first = await build(revision, `${side}-1`);
    const second = await build(revision, `${side}-2`);
    assert.equal(first, second, `${side}: independent build measurements diverged`);
    console.log(JSON.stringify({ side, revision, matchingBuilds: 2, measurements: JSON.parse(first) }));
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
