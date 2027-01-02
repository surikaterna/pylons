import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { declarations, helperModule } from "../packages/authoring/src/source.js";

const root = resolve(import.meta.dir, "..");
const source = `${root}/packages/authoring`;
const units = ["client", "factory", "index", "reader", "shape", "source"];
const compiler = units.flatMap((name) => [`${name}.js`, `${name}.d.ts`]);
const top = ["package.json", "index.d.ts", "README.md", "LICENSE"];
const files = [...top, ...compiler.map((name) => `compiler/${name}`)];
const dependencies = { "@pylons/contracts": "0.1.0-rc.2", typescript: "5.9.3" };

function checkInstalledDependencies() {
  for (const [name, version] of Object.entries(dependencies)) {
    const installed: unknown = JSON.parse(readFileSync(`${root}/node_modules/${name}/package.json`, "utf8"));
    assert(installed && typeof installed === "object");
    assert("name" in installed && installed.name === name, `Expected installed package ${name}`);
    assert("version" in installed && installed.version === version, `Expected installed version ${name}@${version}`);
  }
}

// Independent of the editable template: no extra fields, conditions or dependency edges.
export function checkAuthoringManifest(value: unknown) {
  assert.equal(helperModule, "@pylons/authoring");
  const expected = {
    name: helperModule,
    private: true,
    version: "0.0.0",
    type: "module",
    description: "Private Pylons service declarations and build-time compiler",
    license: "MIT",
    repository: { type: "git", url: "git+https://github.com/surikaterna/pylons.git", directory: "packages/authoring" },
    files: ["index.d.ts", "compiler", "README.md", "LICENSE"],
    exports: {
      ".": { types: "./index.d.ts" },
      "./compiler": { types: "./compiler/index.d.ts", import: "./compiler/index.js" },
    },
    dependencies,
  };
  assert.deepEqual(value, expected);
  // Conditional export resolution observes key order, unlike deep equality.
  assert.equal(JSON.stringify(value), JSON.stringify(expected));
}

function inventory(dir: string, names: string[], child?: string) {
  assert(lstatSync(dir).isDirectory(), dir);
  assert.deepEqual(readdirSync(dir).sort(), (child ? [...names, child] : [...names]).sort());
  for (const name of names) {
    const stat = lstatSync(`${dir}/${name}`);
    assert(stat.isFile() && stat.nlink === 1 && stat.size > 0, name);
  }
}

function metadata() {
  inventory(source, ["manifest.json", "README.md", "LICENSE", "tsconfig.build.json"], "src");
  inventory(
    `${source}/src`,
    units.map((name) => `${name}.ts`),
  );
  assert.deepEqual(readFileSync(`${source}/LICENSE`), readFileSync(`${root}/packages/contracts/LICENSE`));
  const manifest: unknown = JSON.parse(readFileSync(`${source}/manifest.json`, "utf8"));
  checkAuthoringManifest(manifest);
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function checkAuthoringStage(stage: string) {
  inventory(stage, top, "compiler");
  inventory(`${stage}/compiler`, compiler);
  assert.deepEqual(readFileSync(`${stage}/package.json`), Buffer.from(metadata()));
  assert.deepEqual(readFileSync(`${stage}/index.d.ts`), Buffer.from(declarations));
  for (const name of ["LICENSE", "README.md"]) assert.deepEqual(readFileSync(`${stage}/${name}`), readFileSync(`${source}/${name}`));
}

export function checkAuthoringArchive(stage: string, archive: string) {
  checkAuthoringStage(stage);
  const stat = lstatSync(archive);
  assert(stat.isFile() && stat.nlink === 1);
  // Inspect raw names and member kinds before permitting extraction into a consumer.
  const list = (flags: string) =>
    execFileSync("tar", ["--absolute-names", "--quoting-style=escape", flags, archive], { encoding: "utf8" }).split("\n").slice(0, -1);
  const expected = files.map((name) => `package/${name}`).sort();
  assert.deepEqual(list("-tzf").sort(), expected);
  assert.deepEqual(
    list("-tvzf").map((line) => line[0]),
    expected.map(() => "-"),
  );
  for (const name of files) {
    const bytes = execFileSync("tar", ["-xOzf", archive, `package/${name}`]);
    assert.deepEqual(bytes, readFileSync(`${stage}/${name}`), name);
  }
}

export async function withAuthoringPack(consume: (archive: string) => void | Promise<void>) {
  assert.equal(Bun.version, "1.4.2");
  checkInstalledDependencies();
  const manifest = metadata();
  const dir = mkdtempSync("/var/tmp/pylons-private-pack.");
  try {
    const stage = `${dir}/stage`;
    const archive = `${dir}/private.tgz`;
    mkdirSync(stage);
    const args = ["-p", `${source}/tsconfig.build.json`, "--noEmit", "false", "--outDir", `${stage}/compiler`];
    execFileSync(process.execPath, ["--no-install", "node_modules/typescript/bin/tsc", ...args], { cwd: root, stdio: "inherit" });
    writeFileSync(`${stage}/package.json`, manifest, { flag: "wx" });
    writeFileSync(`${stage}/index.d.ts`, declarations, { flag: "wx" });
    for (const name of ["README.md", "LICENSE"]) copyFileSync(`${source}/${name}`, `${stage}/${name}`);
    checkAuthoringStage(stage);
    execFileSync(process.execPath, ["pm", "pack", "--ignore-scripts", "--filename", archive], { cwd: stage });
    checkAuthoringArchive(stage, archive);
    await consume(archive);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
