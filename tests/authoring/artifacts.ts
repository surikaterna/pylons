import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { generate } from "../../packages/authoring/src/index.js";
import { exerciseFactory } from "./ports.js";

type Unit = ReturnType<typeof generate>["units"][number];
const entry = `import { definePlugin, defineService } from "@pylons/authoring";
import { zero } from "./zero.ts";
import { shade } from "./shade.ts";
export const plugin = definePlugin({
  id: "palette", name: "PaletteDeclarationOnly", version: "1.2.3",
  services: [
    defineService({ id: "dark", handler: shade }),
    defineService({ id: "zero", handler: zero, startup: true }),
  ], contributions: [],
});`;
const shade = `export async function shade({ value }: { value: number }): Promise<{ score: number }> {
  Reflect.set(globalThis, "paletteDispatch", arguments.length);
  if (value === -1) {
    const wider = { score: 1, extra: true };
    return wider;
  }
  if (value === -2) return { score: NaN };
  if (value === -3) throw Error("private handler");
  if (value === -4) await Reflect.get(globalThis, "paletteGate");
  return { score: value * 2 };
}`;
const zero = `export async function zero(): Promise<number> {
  Reflect.set(globalThis, "paletteDispatch", arguments.length);
  return arguments.length;
}`;

export const fixture = { entry, shade, zero };

function capture(compile: typeof generate) {
  mkdirSync("author");
  writeFileSync("author/plugin.ts", entry);
  writeFileSync("author/shade.ts", shade);
  writeFileSync("author/zero.ts", zero);
  const { definition, bindings, units } = compile(resolve("author/plugin.ts"));
  rmSync("author", { recursive: true });
  const keys = ["palette.dark", "palette.zero"];
  const declared = definition.extensions.map((item) => item.artifactKey);
  const bound = bindings.map((item) => item.artifactKey);
  const emitted = units.map((item) => item.binding);
  assert.deepEqual(declared, keys);
  assert.deepEqual(bound, keys);
  assert.deepEqual(emitted, bindings);
  return { definition, bindings, units };
}

export function materialize({ entry, sources, binding }: Unit, root = binding.artifactKey, expectedShade = shade) {
  const handler = binding.artifactKey === "palette.dark" ? "./shade.ts" : "./zero.ts";
  assert.equal(entry, "./factory.generated.ts");
  assert.deepEqual(Object.keys(sources).sort(), [entry, handler]);
  assert.equal(sources[handler], handler === "./shade.ts" ? expectedShade : zero);
  mkdirSync(root);
  for (const [name, text] of Object.entries(sources)) writeFileSync(resolve(root, name), text);
  return resolve(root, entry);
}

export function strict(file: string, related: string[], mode: "NodeNext" | "Bundler") {
  const compilerOptions = {
    module: mode === "Bundler" ? "ESNext" : mode,
    moduleResolution: mode,
    types: [],
    lib: ["ES2022"],
    target: "ES2022",
    strict: true,
    noEmit: true,
    verbatimModuleSyntax: true,
    allowImportingTsExtensions: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
  };
  writeFileSync("unit.json", JSON.stringify({ compilerOptions, files: [file] }));
  const args = ["--no-install", "node_modules/typescript/bin/tsc", "-p", "unit.json", "--listFiles"];
  const list = execFileSync(process.execPath, args, { encoding: "utf8" }).trim().split("\n");
  assert(list.includes(file));
  for (const source of related) assert(list.includes(source));
  assert(list.includes(resolve("node_modules/@pylons/contracts/dist/index.d.ts")));
  for (const path of list) {
    const local = resolve(path).slice(process.cwd().length + 1);
    assert(resolve(path).startsWith(`${process.cwd()}/`));
    if (resolve(path) === file || related.includes(resolve(path))) continue;
    assert.match(local, /^node_modules\/(typescript\/lib\/lib\.[\w.]+|@pylons\/contracts\/dist\/[\w-]+)\.d\.ts$/);
  }
}

function inspectEdges(path: string, input: Bun.BuildMetafile["inputs"][string], inputs: string[]) {
  const barrel = resolve("node_modules/@pylons/contracts/dist/index.js");
  for (const edge of input.imports) {
    const target = edge.path === "@pylons/contracts" ? barrel : resolve(path, "..", edge.path);
    if (!edge.external) {
      assert(inputs.includes(resolve(edge.path)) || inputs.includes(target), edge.path);
      continue;
    }
    // Bun marks pruned Contracts barrel re-exports external in the input graph only.
    assert.equal(resolve(path), barrel);
    assert.match(edge.path, /^\.\/[\w-]+\.js$/);
    assert(existsSync(target) && !inputs.includes(target), edge.path);
  }
}

function inspect(meta: Bun.BuildMetafile, file: string, handler: string) {
  const paths = Object.keys(meta.inputs);
  const inputs = paths.map((path) => resolve(path));
  for (const name of [file, handler, resolve("node_modules/@pylons/contracts/dist/index.js")]) assert(inputs.includes(name), name);
  for (const [path, input] of Object.entries(meta.inputs)) {
    if (![file, handler].includes(resolve(path))) {
      assert(resolve(path).startsWith(`${resolve("node_modules/@pylons/contracts/dist")}/`) && path.endsWith(".js"), path);
    }
    inspectEdges(path, input, inputs);
  }
  const outputs = Object.values(meta.outputs);
  assert.equal(outputs.length, 1);
  const output = outputs[0];
  assert(output?.entryPoint && resolve(output.entryPoint) === file);
  assert.deepEqual(output.imports, []);
  assert.deepEqual(output.exports, ["factory"]);
  for (const path of Object.keys(output.inputs)) assert(paths.includes(path), path);
}

export async function buildBytes(unit: Unit, file: string, minify: boolean) {
  const key = unit.binding.artifactKey;
  const build = await Bun.build({
    root: dirname(file),
    entrypoints: [file],
    format: "esm",
    target: "browser",
    splitting: false,
    metafile: true,
    minify,
  });
  assert(build.success && build.metafile);
  inspect(build.metafile, file, resolve(dirname(file), unit.binding.handler.module));
  assert.equal(build.outputs.length, 1);
  const output = build.outputs[0];
  assert(output && output.kind === "entry-point");
  const text = await output.text();
  assert.deepEqual(new Bun.Transpiler({ loader: "js" }).scanImports(text), []);
  assert(!text.includes(process.cwd()));
  assert(!text.includes(key === "palette.dark" ? "palette.zero" : "palette.dark"));
  assert.doesNotMatch(text, /PaletteDeclarationOnly|definePlugin|defineService|@pylons\/(core|authoring)|typescript|\.d\.ts|node:|Bun\.|process\./);
  return Buffer.from(await output.arrayBuffer());
}

async function bundle(unit: Unit, file: string, minify: boolean) {
  const key = unit.binding.artifactKey;
  const path = resolve(`out/${key}${minify ? ".min" : ""}.js`);
  const bytes = await buildBytes(unit, file, minify);
  writeFileSync(path, bytes);
  const artifact = await import(path);
  assert.deepEqual(Object.keys(artifact), ["factory"]);
  await exerciseFactory(artifact.factory, key);
  return Bun.SHA256.hash(bytes, "hex");
}

export async function providers(compile: typeof generate) {
  assert.match(process.cwd(), /^\/var\/tmp\/pylons-authoring\.[a-zA-Z0-9]+\/(consumer|elsewhere\/unrelated\/repeat)$/);
  mkdirSync("out");
  const generated = capture(compile);
  const digests = new Map<string, string>();
  for (const unit of generated.units) {
    const file = materialize(unit);
    const handler = resolve(unit.binding.artifactKey, unit.binding.handler.module);
    strict(file, [handler], "NodeNext");
    strict(file, [handler], "Bundler");
    await bundle(unit, file, false);
    digests.set(unit.binding.artifactKey, await bundle(unit, file, true));
  }
  return { generated, digests };
}

export async function exercise(compile: typeof generate) {
  const { exerciseRuntime } = await import("./runtime.js");
  const { generated, digests } = await providers(compile);
  await exerciseRuntime(generated, digests);
  console.log("RC2 startup, demand, invocation, pending revoke, fresh generation and shutdown passed");
  return generated;
}
