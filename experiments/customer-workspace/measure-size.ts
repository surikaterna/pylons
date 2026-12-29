import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

type Entry = "direct" | "candidate";

function closure(entry: Entry, inputs: string[]) {
  const local = [entry, "browser", "customer", "provider", "workspace", "request"];
  if (entry === "candidate") local.push("client");
  const files = new Set(local.map((name) => resolve(import.meta.dir, `${name}.ts`)));
  const packages = new Map<string, number>();
  for (const input of inputs) {
    if (files.delete(resolve(input))) continue;
    const match = /^(?:packages\/(core|contracts)|node_modules\/@scompr\/(client|types|core))\/dist\/.+\.m?js$/.exec(input);
    assert.ok(match, `unexpected browser input: ${input}`);
    const name = match[1] ? `@pylons/${match[1]}` : `@scompr/${match[2]}`;
    if (entry === "direct") assert.ok(!match[2]);
    packages.set(name, (packages.get(name) ?? 0) + 1);
  }
  assert.equal(files.size, 0);
  return Object.fromEntries(packages);
}

async function build(entry: Entry) {
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, `${entry}.ts`)],
    target: "browser",
    format: "esm",
    minify: true,
    metafile: true,
  });
  const [file] = result.outputs;
  assert.ok(result.success && result.outputs.length === 1 && file);
  assert.deepEqual(new Bun.Transpiler({ loader: "js" }).scanImports(await file.text()), []);
  assert.ok(result.metafile);
  const inputs = Object.keys(result.metafile.inputs).sort();
  const bytes = Buffer.from(await file.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  console.log(entry, sha256, inputs.length, closure(entry, inputs));
  return { bytes, inputs };
}

async function measure(entry: Entry) {
  const first = await build(entry);
  assert.deepEqual(await build(entry), first);
  console.log(entry, JSON.stringify(first.inputs));
  await Bun.write(resolve(import.meta.dir, `${entry}.mjs`), first.bytes);
  const options = { input: first.bytes };
  const sizes = {
    raw: first.bytes.length,
    gzip: execFileSync("gzip", ["-n", "-9", "-c"], options).length,
    brotli: execFileSync("brotli", ["-q", "11", "-c"], options).length,
  };
  console.log(entry, sizes);
  return sizes;
}

const direct = await measure("direct");
const candidate = await measure("candidate");
console.log("delta", { raw: candidate.raw - direct.raw, gzip: candidate.gzip - direct.gzip, brotli: candidate.brotli - direct.brotli });
