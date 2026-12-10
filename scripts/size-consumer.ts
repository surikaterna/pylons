import assert from "node:assert/strict";
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { assertPluginSize } from "./size-budget.js";
import { assertSizeGraph, expectedSizeGraph, expectedSizeVersion, parseSizeProfile, verifySizeEditorInputs } from "./size-profile.js";

const [install, slug, title, mode, extra] = process.argv.slice(2);
assert(install && slug && title && !extra);
const profile = parseSizeProfile(mode);
const cwd = await realpath(process.cwd());
const expected = expectedSizeGraph(profile);
const core = 'export * from "@pylons/core";';
const checked = 'export { parseResolvedPlan } from "@pylons/contracts";';
const adapter = 'export * from "@pylons/loader-mf/browser";';
const entries = {
  core,
  checkedCore: `${core}\n${checked}`,
  adapter,
  combined: `${core}\n${adapter}`,
  checkedCombined: `${core}\n${checked}\n${adapter}`,
  mf: 'export { createInstance } from "@module-federation/runtime";',
};
const coreExports = ["RuntimeConfigurationError", "createRuntime", "createVersionOwnership"];
const adapterExports = ["createBrowserLoader"];
const exportsByEntry = {
  core: coreExports,
  checkedCore: [...coreExports, "parseResolvedPlan"],
  adapter: adapterExports,
  combined: [...coreExports, ...adapterExports],
  checkedCombined: [...coreExports, ...adapterExports, "parseResolvedPlan"],
  mf: ["createInstance"],
};

function command(args: string[], stdin?: Uint8Array) {
  const output = Bun.spawnSync(args, { ...(stdin ? { stdin } : {}), timeout: 60_000 });
  assert.equal(output.exitCode, 0, `${args.join(" ")}: ${output.stderr.toString()}`);
  return output.stdout;
}

function digest(bytes: Uint8Array, label: string) {
  assert(bytes.byteLength > 0, `${label}: empty output`);
  return { bytes: bytes.byteLength, sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") };
}

function measures(bytes: Uint8Array, label: string) {
  return {
    raw: digest(bytes, `${label}.raw`),
    gzip: digest(command(["gzip", "-n", "-9", "-c"], bytes), `${label}.gzip`),
    brotli: digest(command(["brotli", "-q", "11", "-c"], bytes), `${label}.brotli`),
  };
}

async function installedGraph() {
  const paths = [];
  for (const entry of await readdir("node_modules")) {
    if (entry.startsWith(".")) continue;
    if (entry.startsWith("@")) paths.push(...(await readdir(join("node_modules", entry))).map((name) => `${entry}/${name}`));
    else paths.push(entry);
  }
  assertSizeGraph(profile, paths);
  return Promise.all(
    paths.sort().map(async (name) => {
      const path = join(cwd, "node_modules", name);
      assert.equal(await realpath(path), path);
      const { version, dependencies } = await Bun.file(join(path, "package.json")).json();
      assert.equal(version, expectedSizeVersion(name));
      return { name, version, dependencies: dependencies ?? {} };
    }),
  );
}

async function verifyImports() {
  const entries = [
    ["@pylons/contracts", "contracts/dist/index.js"],
    ["@pylons/core", "core/dist/index.js"],
    ["@pylons/loader-mf/browser", "loader-mf/dist/browser.js"],
  ] as const;
  return Promise.all(
    entries.map(async ([specifier, entry]) => {
      const path = `node_modules/@pylons/${entry}`;
      const file = join(cwd, path);
      assert.equal(Bun.fileURLToPath(import.meta.resolve(specifier)), file);
      assert.equal(await realpath(file), file);
      return { specifier, path };
    }),
  );
}

async function bundle(entry: string, minify: boolean) {
  const build = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm", minify, metafile: true });
  const [file] = build.outputs;
  assert(build.success && file?.kind === "entry-point" && build.outputs.length === 1 && build.metafile);
  const [output] = Object.values(build.metafile.outputs);
  assert(output && Object.keys(build.metafile.outputs).length === 1 && output.imports.length === 0);
  // Input metadata also lists elided type/build-time edges. Check the delivered JS for imports.
  const source = await file.text();
  assert.deepEqual(new Bun.Transpiler({ loader: "js" }).scanImports(source), [], `External import in ${entry}`);
  const groups: Record<string, number> = {};
  const inputs = Object.keys(build.metafile.inputs).sort();
  for (const input of inputs) {
    const path = join(cwd, input);
    assert(/\.(?:[cm]?js|ts)$/.test(input), `Non-code bundle input: ${input}`);
    assert(!input.startsWith("/") && !input.split("/").includes(".."));
    assert.equal(await realpath(path), path);
    const group = input.match(/^node_modules\/(@[^/]+\/[^/]+|[^/]+)/)?.[1] ?? "entry/app";
    assert(group === "entry/app" || expected.has(group), input);
    groups[group] = (groups[group] ?? 0) + (output.inputs[input]?.bytesInOutput ?? 0);
  }
  return { bytes: new Uint8Array(await file.arrayBuffer()), inputs, groups, exports: output.exports.sort() };
}

async function probe(name: keyof typeof entries) {
  const entry = `${name}.ts`;
  await Bun.write(entry, entries[name]);
  const { bytes, ...graph } = await bundle(entry, true);
  assert.deepEqual(graph.exports, [...exportsByEntry[name]].sort(), name);
  return { ...measures(bytes, name), ...graph };
}

async function editor(install: string) {
  const app = "examples/host-plugin-quickstart";
  const path = join(cwd, app, "serve.ts");
  const { serveEditor }: typeof import("../examples/host-plugin-quickstart/serve.js") = await import(path);
  const { server, inputs } = await serveEditor(0, install);
  try {
    const response = await fetch(new URL("editor.js", server.url));
    assert.equal(response.status, 200);
    const bytes = await response.bytes();
    const { bytes: rebuilt, ...graph } = await bundle(`${app}/editor.ts`, false);
    assert.deepEqual(bytes, rebuilt, "Metafile must describe the actual HTTP response");
    assert.deepEqual([...inputs].sort(), graph.inputs);
    await verifySizeEditorInputs(profile, graph.inputs);
    return { ...measures(bytes, "editor"), ...graph };
  } finally {
    await server.stop(true);
  }
}

const installed = await installedGraph();
const imports = await verifyImports();
const bundles = {
  core: await probe("core"),
  checkedCore: await probe("checkedCore"),
  adapter: await probe("adapter"),
  combined: await probe("combined"),
  checkedCombined: await probe("checkedCombined"),
  mf: await probe("mf"),
};
const remotes = { slugify: digest(await Bun.file(slug).bytes(), "slugify"), titleCase: digest(await Bun.file(title).bytes(), "titleCase") };
for (const [name, { bytes }] of Object.entries(remotes)) assertPluginSize(name, bytes);
console.log(JSON.stringify({ installed, imports, bundles, editor: await editor(install), remotes }));
