import { deepStrictEqual, ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const name = process.argv[2];
const meta = JSON.parse(readFileSync("meta.json", "utf8"));
const inputs = Object.keys(meta.inputs).sort();
const state = "experiments/customer-workspace/state/";
const host = [
  "react-dom/cjs/react-dom-client.production.js",
  "react-dom/cjs/react-dom.production.js",
  "react-dom/client.js",
  "react-dom/index.js",
  "react/cjs/react-jsx-runtime.production.js",
  "react/cjs/react.production.js",
  "scheduler/cjs/scheduler.production.js",
].map((path) => `node_modules/${path}`);
ok(name && ["feed", "retained", "host", "existing", "projected"].includes(name));
const expected = [`${name}.ts`];
if (name !== "host") expected.push(`${state}selection.ts`);
if (name !== "host" && name !== "feed") expected.push(`${state}session.ts`);
if (name !== "feed" && name !== "retained") expected.push(...host);
if (name === "projected") expected.push(`${state}browser/views.tsx`);
deepStrictEqual(inputs, expected.sort());
deepStrictEqual(Object.keys(meta.outputs), ["./out.js"]);
deepStrictEqual(meta.outputs["./out.js"].imports, []);

const raw = readFileSync("out.js");
const gzip = execFileSync("/usr/bin/gzip", ["-n", "-9", "-c"], { input: raw });
const br = execFileSync("/usr/bin/brotli", ["-q", "11", "-c"], { input: raw });
function describe(bytes: Buffer) {
  return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}
console.log(JSON.stringify({ name, inputs, raw: describe(raw), gzip: describe(gzip), br: describe(br) }));
