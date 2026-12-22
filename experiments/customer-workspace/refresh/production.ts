import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// M3's full production control builds twice and checks exports and zero external imports.
const log = readFileSync("production.log", "utf8");
const graph = /^full matching builds, inputs 117 (.+)$/m.exec(log)?.[1];
assert(graph);
const inputs: unknown = JSON.parse(graph);
assert(Array.isArray(inputs) && new Set(inputs).size === 117 && inputs.length === 117);
const runtime = /^packages\/(contracts|core|loader-mf)\/src\/[\w-]+\.ts$/;
const vendor = /^node_modules\/(@module-federation\/(runtime|runtime-core|sdk|error-codes)|react|react-dom|scheduler)\//;
const local =
  /^(artifacts\/(bridge|install|operator)|federated\/(adapter|base|full|neutral|renderer)|implementation|order-editor|runtime\/(channel|resolver)|ui\/(host|session|vanilla))\.tsx?$/;
for (const input of inputs) {
  assert(typeof input === "string");
  assert(!/development|refresh|vite|hmr|compiler|typescript|\.\./i.test(input), input);
  const prefix = "experiments/customer-workspace/composition/";
  assert(runtime.test(input) || vendor.test(input) || (input.startsWith(prefix) && local.test(input.slice(prefix.length))), input);
}
const hash = "27c627ea9598873d3babd89fd9bf439f800e89e633acfb2e7943fe3e8693aa9c";
assert.equal(/^full \{.*\} SHA256 raw\/gzip\/br (\w+)/m.exec(log)?.[1], hash);
console.log("M3 full production: 117 allowed inputs, unchanged SHA256", hash);
