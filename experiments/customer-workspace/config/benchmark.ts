import { deepStrictEqual, ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative } from "node:path";

const root = "experiments/customer-workspace";
const scope = `${root}/config`;
const shared = ["records", "runtime/adapter", "runtime/guards"].map((name) => `${root}/authoring/${name}.ts`);
shared.push("packages/contracts/src/snapshot.ts");

function fingerprint(bytes: Buffer) {
  return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function measure(input: Buffer) {
  return {
    raw: fingerprint(input),
    gzip: fingerprint(execFileSync("gzip", ["-n", "-9", "-c"], { input })),
    brotli: fingerprint(execFileSync("brotli", ["-q", "11", "-c"], { input })),
  };
}

async function build(entry: string, local: string[]) {
  const result = await Bun.build({
    entrypoints: [`${scope}/${entry}.ts`],
    target: "browser",
    format: "esm",
    minify: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    metafile: true,
  });
  const [script] = result.outputs;
  ok(result.success && result.outputs.length === 1 && script && result.metafile);
  deepStrictEqual(
    Object.values(result.metafile.outputs).map((output) => output.imports),
    [[]],
  );
  const inputs = Object.keys(result.metafile.inputs)
    .map((file) => relative(process.cwd(), file))
    .sort();
  deepStrictEqual(inputs, [...shared, ...[entry, ...local].map((name) => `${scope}/${name}.ts`)].sort());
  return { inputs, ...measure(Buffer.from(await script.arrayBuffer())) };
}

async function round() {
  return {
    baseline: await build("baseline", []),
    configured: await build("configured", ["validate"]),
    editing: await build("editing", ["configured", "validate", "hosts"]),
    schema: measure(readFileSync(`${scope}/customer.schema.json`)),
  };
}

const first = await round();
deepStrictEqual(await round(), first);
console.log("Matching browser builds and schema (bytes / SHA-256)", JSON.stringify(first, null, 2));
