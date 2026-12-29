import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { filename, pin, release } from "../artifacts/operator.ts";
import { bundle, html } from "./fixture.ts";

type Entry = "base" | "neutral" | "adapter" | "renderer" | "full";
const surfaces = {
  base: ["release", "createRuntime", "createBrowserLoader"],
  neutral: ["implementationRef", "channel", "resolver"],
  adapter: ["install", "OrderEditor", "vanilla"],
  renderer: ["createRoot", "jsx"],
  full: ["bindings", "renderField"],
};
type Sizes = { raw: number; gzip: number; brotli: number };
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function measure(label: string, input: Buffer): Sizes {
  const gzip = execFileSync("gzip", ["-n", "-9", "-c"], { input });
  const brotli = execFileSync("brotli", ["-q", "11", "-c"], { input });
  const sizes = { raw: input.length, gzip: gzip.length, brotli: brotli.length };
  console.log(label, JSON.stringify(sizes), "SHA256 raw/gzip/br", hash(input), hash(gzip), hash(brotli));
  return sizes;
}

function delta(label: string, after: Sizes, before: Sizes) {
  console.log(label, JSON.stringify({ raw: after.raw - before.raw, gzip: after.gzip - before.gzip, brotli: after.brotli - before.brotli }));
}

async function control(entry: Entry) {
  const build = await Bun.build({
    entrypoints: [`federated/${entry}.ts`],
    target: "browser",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    metafile: true,
  });
  const [script] = build.outputs;
  ok(build.success && script && build.outputs.length === 1 && build.metafile);
  const inputs = Object.keys(build.metafile.inputs)
    .map((file) => relative(resolve("../../.."), resolve(file)))
    .sort();
  const [output] = Object.values(build.metafile.outputs);
  ok(output);
  for (const [layer, names] of Object.entries(surfaces)) {
    const included = layer === "base" || entry === layer || entry === "full" || (entry === "adapter" && layer === "neutral");
    for (const name of names) equal(output.exports.includes(name), included, `${entry}: ${name}`);
  }
  deepStrictEqual(output.imports, []);
  ok(inputs.includes("packages/core/src/index.ts") && inputs.includes("packages/loader-mf/src/browser.ts"));
  ok(!inputs.some((file) => /\/(ui\/editor|artifacts\/remote|federated\/client)\.ts$/.test(file)));
  const react = entry === "renderer" || entry === "full";
  equal(
    inputs.some((file) => /node_modules\/(react|react-dom|scheduler)\//.test(file)),
    react,
  );
  if (react) {
    ok(inputs.includes("node_modules/react-dom/cjs/react-dom-client.production.js"));
    ok(inputs.includes("node_modules/react/cjs/react.production.js"));
    ok(!inputs.some((file) => file.endsWith(".development.js")));
  }
  equal(
    inputs.some((file) => file.endsWith("/runtime/resolver.ts")),
    entry !== "base" && entry !== "renderer",
  );
  return { bytes: Buffer.from(await script.arrayBuffer()), inputs };
}

async function repeat(entry: Entry | "client") {
  const build = () => (entry === "client" ? bundle() : control(entry));
  const first = await build();
  const second = await build();
  deepStrictEqual(first.inputs, second.inputs);
  deepStrictEqual(first.bytes, second.bytes);
  console.log(entry, "matching builds, inputs", first.inputs.length, JSON.stringify(first.inputs));
  return measure(entry, first.bytes);
}

const base = await repeat("base");
const neutral = await repeat("neutral");
const adapter = await repeat("adapter");
const renderer = await repeat("renderer");
const full = await repeat("full");
delta("neutral - base", neutral, base);
delta("adapter - neutral", adapter, neutral);
delta("renderer - base", renderer, base);
delta("full - renderer", full, renderer);
delta("full - base", full, base);
await repeat("client");
measure("document", Buffer.from(html));
const { plan } = release(12345, { write() {} });
measure("embedded definition JSON proxy", Buffer.from(JSON.stringify(plan.definitions[0])));
const remote = readFileSync(`artifacts/release/public/${filename}`);
equal(hash(remote), pin.digest);
equal(remote.length, pin.bytes);
measure(filename, remote);
