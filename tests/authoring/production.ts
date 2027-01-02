import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type ArtifactBinding, parseArtifactBinding } from "@pylons/contracts";
import type { generate } from "../../packages/authoring/src/index.js";

type Generated = ReturnType<typeof generate>;
type Build = (options: { entry: string; output: string; filename: string; container: string; slugScratch: string }) => Promise<string>;
type Unit = Generated["units"][number];

function pin(extensionId: string, artifactKey: string, container: string, raw: number, digest: string) {
  const binding: ArtifactBinding = {
    extensionId,
    artifactKey,
    artifactVersion: "1.2.3",
    locator: `https://fixture.invalid/${container}.js`,
    loaderId: "mf-single-script",
    integrity: { algorithm: "sha256", digest },
  };
  const parsed = parseArtifactBinding(binding);
  assert(parsed.success);
  return { binding: parsed.data, container, raw };
}

// Operator inputs, never derived from the generated bindings or measured outputs.
const dark = pin("dark", "palette.dark", "palette_dark", 7204, "10bd853dc8ea2695b1c4a4d296ed532417ded935d499e18d914290de88699d60");
const zero = pin("zero", "palette.zero", "palette_zero", 6721, "493d26b7cc0fee1f848808ef01e8e740e06f4e860947a1617990be98084c3165");
type Pin = ReturnType<typeof pin>;

function authorize(expected: Pin, binding: ArtifactBinding, bytes: Buffer) {
  const parsed = parseArtifactBinding(binding);
  assert(parsed.success);
  assert.deepEqual(parsed.data, expected.binding, "operator binding mismatch");
  assert(bytes.length > 0 && bytes.length <= 16_384);
  assert.equal(Bun.SHA256.hash(bytes, "hex"), expected.binding.integrity.digest, "script digest mismatch");
  assert.equal(bytes.length, expected.raw);
}

function inspect(script: string, container: string) {
  assert.deepEqual(new Bun.Transpiler({ loader: "js" }).scan(script), { imports: [], exports: [] });
  assert(script.startsWith(`var ${container};\n`) && script.includes(`\n${container} = __webpack_exports__;`));
  assert.match(
    script,
    /var moduleMap = \{\s*"\.\/factory": \(\) => \{\s*return Promise\.resolve\(\)\.then\([()\s=>]*__webpack_require__\(\d+\)\)+;\s*\}\s*\};/,
  );
  assert.match(script, /__webpack_require__\.d\(__webpack_exports__, \{\s*\/\* harmony export \*\/\s+factory: [^\n]+\n\/\* harmony export \*\/ \}\);/);
  assert.match(script, /__webpack_require__\.d\(exports, \{\s*get: \(\) => \(get\),\s*init: \(\) => \(init\)\s*\}\);/);
  assert.doesNotMatch(
    script,
    /\brequire\s*\(|\b(import|fetch|importScripts|Worker|XMLHttpRequest|document|webpackChunk\w*)\b|__webpack_require__\.(e|f|l|u)\b/,
  );
}

async function release(unit: Unit, expected: Pin, build: Build) {
  const { extensionId, artifactKey } = unit.binding;
  const { container } = expected;
  assert.equal(extensionId, expected.binding.extensionId);
  assert.equal(artifactKey, expected.binding.artifactKey);
  assert.deepEqual(unit.binding.capability, { capabilityId: artifactKey, contractVersion: "1" });
  const filename = `${container}.js`;
  const slugScratch = resolve(artifactKey);
  const output = resolve(slugScratch, "public");
  const entry = resolve(slugScratch, unit.entry);
  const artifact = await build({ entry, output, filename, container, slugScratch });
  assert.equal(artifact, resolve(output, filename));
  assert.deepEqual(readdirSync(output), [filename]);
  const stage = resolve(slugScratch, "author-stage");
  assert.deepEqual(readdirSync(stage), ["handler.js"]);
  assert.deepEqual(readFileSync(resolve(stage, "handler.js")), readFileSync(`out/${artifactKey}.min.js`));
  const bytes = readFileSync(artifact);
  const binding: ArtifactBinding = {
    extensionId,
    artifactKey,
    locator: `https://fixture.invalid/${filename}`,
    artifactVersion: "1.2.3",
    loaderId: "mf-single-script",
    integrity: { algorithm: "sha256", digest: Bun.SHA256.hash(bytes, "hex") },
  };
  authorize(expected, binding, bytes);
  inspect(bytes.toString(), container);
  const gzip = execFileSync("gzip", ["-n", "-9", "-c"], { input: bytes }).length;
  const brotli = execFileSync("brotli", ["-q", "11", "-c"], { input: bytes }).length;
  console.log(filename, { raw: bytes.length, gzip, brotli });
  return bytes;
}

export async function production({ definition, units }: Generated, build: Build) {
  assert.equal(definition.identity.pluginId, "palette");
  assert.equal(definition.identity.definitionVersion, "1.2.3");
  const [first, second] = units;
  assert(first && second && units.length === 2);
  const a = await release(first, dark, build);
  const b = await release(second, zero, build);
  assert.throws(() => authorize(dark, zero.binding, a), /operator binding mismatch/);
  assert.throws(() => authorize(dark, { ...dark.binding, locator: zero.binding.locator }, a), /operator binding mismatch/);
  assert.throws(() => authorize(dark, { ...dark.binding, integrity: zero.binding.integrity }, b), /operator binding mismatch/);
  assert.throws(() => authorize(dark, dark.binding, b), /script digest mismatch/);
  assert.throws(() => authorize(zero, zero.binding, a), /script digest mismatch/);
  const changed = Buffer.from(a);
  changed[0] = 0;
  assert.throws(() => authorize(dark, dark.binding, changed), /script digest mismatch/);
  assert.throws(() => inspect(`${a}\n__webpack_require__.e(1);`, dark.container));
  console.log("Pinned single-script containers and substitution checks passed");
}
