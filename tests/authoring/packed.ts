import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { helperModule } from "../../packages/authoring/src/source.js";
import { checkAuthoringArchive, checkAuthoringStage, withAuthoringPack } from "../../scripts/pack-authoring.js";
import { install } from "./install.js";

const build = process.cwd();
assert.match(build, /^\/var\/tmp\/pylons-authoring\.[a-zA-Z0-9]+\/build$/);
const consumer = resolve("../consumer");
const modules = `${consumer}/node_modules`;
const installed = `${modules}/${helperModule}`;

function mutations(archive: string) {
  const dir = resolve("../mutations");
  mkdirSync(dir);
  execFileSync("tar", ["-xzf", archive, "-C", dir]);
  const stage = `${dir}/stage`;
  const fixture = `${dir}/package`;
  cpSync(fixture, stage, { recursive: true });
  const names = readdirSync(fixture, { recursive: true })
    .filter((name) => name !== "compiler")
    .map((name) => `package/${name}`);
  const altered = `${dir}/altered.tgz`;
  const repack = () => execFileSync("tar", ["-czf", altered, ...names], { cwd: dir });
  repack();
  checkAuthoringArchive(stage, altered);
  writeFileSync(`${fixture}/extra`, "unexpected");
  execFileSync("tar", ["-czf", altered, ...names, "package/extra"], { cwd: dir });
  assert.throws(() => checkAuthoringArchive(stage, altered));
  appendFileSync(`${fixture}/compiler/index.js`, "\n");
  repack();
  assert.throws(() => checkAuthoringArchive(stage, altered));
  rmSync(`${fixture}/compiler/index.js`);
  symlinkSync("source.js", `${fixture}/compiler/index.js`);
  repack();
  assert.throws(() => checkAuthoringArchive(stage, altered));
  writeFileSync(`${stage}/.hidden`, "ignored by pack");
  assert.throws(() => checkAuthoringStage(stage));
  rmSync(`${stage}/.hidden`);
  appendFileSync(`${stage}/index.d.ts`, "\n");
  assert.throws(() => checkAuthoringStage(stage));
  rmSync(`${stage}/index.d.ts`);
  symlinkSync("../package/index.d.ts", `${stage}/index.d.ts`);
  assert.throws(() => checkAuthoringStage(stage));
}

function provision(archive: string) {
  execFileSync("tar", ["-xzf", archive, "-C", `${modules}/@pylons`]);
  renameSync(`${modules}/@pylons/package`, installed);
  for (const name of ["typescript", "@pylons/contracts", "@pylons/core"]) cpSync(`node_modules/${name}`, `${modules}/${name}`, { recursive: true });
  writeFileSync(`${consumer}/package.json`, '{"private":true,"type":"module"}');
}

const entry = `import { definePlugin, defineService } from "@pylons/authoring";
import { shade } from "./shade.ts";
export const plugin = definePlugin({
  id: "palette", name: "Palette", version: "1.2.3",
  services: [defineService({ id: "dark", handler: shade })],
  contributions: [
    { id: "details", kind: "ghost:view", required: false, requires: ["dark"], metadata: { title: "Details" } },
    { id: "ranking", kind: "redemeine:projection", required: false, requires: ["dark"], metadata: { field: "score" } },
  ],
});`;
const handler = "export async function shade({ value }: { value: number }) { return value < 128; }";
const probe = `import { plugin } from "./colors.ts";
import { definePlugin } from "@pylons/authoring";
import { extract, generate } from "@pylons/authoring/compiler";
import type { PluginDefinition } from "@pylons/contracts";
extract("colors.ts").definition satisfies PluginDefinition;
generate("colors.ts").units[0]?.entry satisfies string | undefined;
plugin.id satisfies "palette";
const details = plugin.contributions[0];
details.id satisfies "details";
details.kind satisfies "ghost:view";
details.required satisfies false;
details.requires satisfies readonly ["dark"];
details.metadata.title satisfies "Details";
plugin.contributions[1].metadata.field satisfies "score";
// @ts-expect-error contribution references cannot widen the service IDs
definePlugin({ ...plugin, contributions: [{ ...details, requires: ["drak"] }] });
const service = plugin.services[0];
service.id satisfies "dark";
service.handler({ value: 1 }) satisfies Promise<boolean>;
// @ts-expect-error literal ID, not any
plugin.id satisfies "other";
// @ts-expect-error literal service ID
service.id satisfies "light";
// @ts-expect-error wrong input
service.handler({ value: "bad" });
// @ts-expect-error wrong output
service.handler({ value: 1 }) satisfies Promise<number>;
// @ts-expect-error compiler internals are not exported
import "@pylons/authoring/compiler/source.js";`;

function types(mode: "NodeNext" | "Bundler") {
  const args = [
    "--no-install",
    "node_modules/typescript/bin/tsc",
    "--strict",
    "--noEmit",
    "--noUncheckedIndexedAccess",
    "--exactOptionalPropertyTypes",
    "--allowImportingTsExtensions",
    "--verbatimModuleSyntax",
    "--noUncheckedSideEffectImports",
    "--moduleResolution",
    mode,
    "--module",
    mode === "Bundler" ? "ESNext" : mode,
    "--target",
    "ES2022",
    "--lib",
    "ES2022",
    "--listFiles",
    "probe.ts",
  ];
  const files = execFileSync(process.execPath, args, { cwd: consumer, encoding: "utf8" }).split("\n");
  assert(files.includes(`${installed}/index.d.ts`));
  assert(files.includes(`${installed}/compiler/index.d.ts`));
  for (const file of files) assert(!file || resolve(consumer, file).startsWith(`${consumer}/`), file);
}

const run = `import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { extract, generate, generateWithClients } from "@pylons/authoring/compiler";
import { parsePluginDefinition } from "@pylons/contracts";
for (const name of ["typescript", "@pylons/contracts", "@pylons/authoring/compiler"]) {
  assert(import.meta.resolve(name).startsWith(import.meta.url.replace("run.mjs", "node_modules/")));
}
await assert.rejects(import("@pylons/authoring"));
await assert.rejects(import("@pylons/authoring/compiler/source.js"));
const entry = import.meta.dir + "/colors.ts";
const result = extract(entry);
const generated = generate(entry);
const enriched = generateWithClients(entry);
assert.deepEqual(generated, { ...result, units: generated.units });
assert.deepEqual(enriched, { ...generated, clients: enriched.clients });
assert.deepEqual(generated.units[0].binding, result.bindings[0]);
const requires = [result.bindings[0].capability];
assert.deepEqual(result.definition.contributions, [
  { id: "details", kind: "ghost:view", required: false, metadata: { data: { title: "Details" }, requires } },
  { id: "ranking", kind: "redemeine:projection", required: false, metadata: { data: { field: "score" }, requires } },
]);
assert(parsePluginDefinition(result.definition).success);
assert.equal(result.definition.identity.pluginId, "palette");
assert.deepEqual(result.bindings[0].handler, { module: "./shade.ts", exportName: "shade" });
assert.equal(result.bindings[0].artifactKey, "palette.dark");
const runtime = await Bun.build({ root: import.meta.dir, entrypoints: [import.meta.dir + "/shade.ts"], target: "browser", metafile: true });
assert.deepEqual(Object.keys(runtime.metafile.inputs), ["../consumer/shade.ts"]);
writeFileSync(import.meta.dir + "/shade.ts", "globalThis.evaluated = true;\\n${handler}");
assert.throws(() => extract(entry), /^Error: shade\\.ts:1:1: put one named async function/);
assert.equal(globalThis.evaluated, undefined);`;

const installing = process.argv[2] === "--install";
await withAuthoringPack((archive) => {
  mutations(archive);
  return installing ? install(consumer, archive, process.argv[3]) : provision(archive);
});
writeFileSync(`${consumer}/colors.ts`, entry);
writeFileSync(`${consumer}/shade.ts`, handler);
writeFileSync(`${consumer}/probe.ts`, probe);
writeFileSync(`${consumer}/run.mjs`, run);
types("NodeNext");
types("Bundler");
execFileSync(process.execPath, ["--no-install", `${consumer}/run.mjs`], { cwd: "../elsewhere", stdio: "inherit" });
console.log("Private authoring archive, strict NodeNext/Bundler and isolated extraction passed");

if (installing) {
  for (const name of ["artifacts", "ports"]) cpSync(`tests/authoring/${name}.ts`, `${consumer}/${name}.ts`);
  writeFileSync(
    `${consumer}/providers.mjs`,
    `import { generate } from "@pylons/authoring/compiler";
import { providers } from "./artifacts.ts";
await providers(generate);`,
  );
  execFileSync(process.execPath, ["--no-install", "providers.mjs"], { cwd: consumer, stdio: "inherit" });
  console.log("Installed compiler and two isolated providers passed");
  process.exit(0);
}

const repeat = resolve("../elsewhere/unrelated/repeat");
const mirror = process.argv[2];
if (mirror) {
  assert.match(mirror, /^\/var\/tmp\/customer-author\.\w+$/);
  cpSync("tests/authoring/production.ts", `${consumer}/production.ts`);
}
for (const name of ["artifacts", "ports", "runtime"]) cpSync(`tests/authoring/${name}.ts`, `${consumer}/${name}.ts`);
writeFileSync(
  `${consumer}/build.mjs`,
  `import { generate } from "@pylons/authoring/compiler";
import { exercise } from "./artifacts.ts";
const generated = await exercise(generate);
${
  mirror
    ? `import { buildArtifact } from "${mirror}/build-artifact.ts";
import { production } from "./production.ts";
await production(generated, buildArtifact);`
    : ""
}`,
);
cpSync(consumer, repeat, { recursive: true });
for (const cwd of [consumer, repeat]) execFileSync(process.execPath, ["--no-install", "build.mjs"], { cwd, stdio: "inherit" });
const names = readdirSync(`${consumer}/out`).sort();
assert.deepEqual(names, ["palette.dark.js", "palette.dark.min.js", "palette.zero.js", "palette.zero.min.js"]);
assert.deepEqual(readdirSync(`${repeat}/out`).sort(), names);
for (const name of names) {
  const bytes = readFileSync(`${consumer}/out/${name}`);
  assert.deepEqual(readFileSync(`${repeat}/out/${name}`), bytes);
  console.log(`${name}: ${bytes.length} bytes`);
}
if (mirror) {
  for (const id of ["dark", "zero"]) {
    const path = `palette.${id}/public/palette_${id}.js`;
    assert.deepEqual(readFileSync(`${repeat}/${path}`), readFileSync(`${consumer}/${path}`));
  }
}
