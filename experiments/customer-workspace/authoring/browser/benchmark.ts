import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pins } from "../artifacts/operator.ts";
import { extract } from "../extract/index.ts";
import { browserBuild, discovery, html, type Remote } from "./fixture.ts";

type Sizes = { raw: number; gzip: number; brotli: number };
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function measure(label: string, input: Buffer): Sizes {
  const gzip = execFileSync("gzip", ["-n", "-9", "-c"], { input });
  const brotli = execFileSync("brotli", ["-q", "11", "-c"], { input });
  const sizes = { raw: input.length, gzip: gzip.length, brotli: brotli.length };
  console.log(label, JSON.stringify(sizes), "raw sha256", hash(input));
  return sizes;
}

function combine(a: Sizes, b: Sizes, sign = 1): Sizes {
  return { raw: a.raw + sign * b.raw, gzip: a.gzip + sign * b.gzip, brotli: a.brotli + sign * b.brotli };
}

function authoring() {
  const source = readFileSync("plugin.ts", "utf8").split("\n");
  for (const [kind, id] of Object.entries({ Service: "historyRecords", View: "history", Action: "rename" })) {
    const rows = source.filter((line) => line.includes(`define${kind}({ id: "${id}"`));
    equal(rows.length, 1);
    if (kind === "View") {
      console.log(id, "plugin.ts: 1 row");
      continue;
    }
    ok(source.includes(`import { ${id} } from "./${id}.ts";`));
    const lines = readFileSync(`${id}.ts`, "utf8").trimEnd().split("\n").length;
    console.log(id, `plugin.ts: import + row; ${id}.ts: ${lines} lines`);
  }
  for (let round = 1; round <= 3; round++) {
    const start = performance.now();
    const { definition } = extract();
    console.log("repeat extract ms", (performance.now() - start).toFixed(1));
    equal(JSON.stringify(definition), discovery);
    const demand = definition.extensions.filter(({ activation }) => activation.kind === "demand-capability");
    equal(demand.length, 3);
    if (round === 1) console.log("RC2 activation objects", definition.extensions.length, "repeated demand capabilities", demand.length);
  }
}

async function host(entry: Parameters<typeof browserBuild>[0]) {
  const first = await browserBuild(entry);
  const second = await browserBuild(entry);
  deepStrictEqual(first.inputs, second.inputs);
  equal(hash(first.bytes), hash(second.bytes));
  console.log(entry, "matching builds, inputs", first.inputs.length, JSON.stringify(first.inputs));
  return measure(entry, first.bytes);
}

function remote(id: Remote) {
  const name = `customer_${id}`;
  const release = `artifacts/release/${name}`;
  const bytes = readFileSync(`${release}/public/${name}.js`);
  equal(hash(bytes), pins[id].digest);
  const full = measure(id, bytes);
  const staged = measure(`${id} staged`, readFileSync(`${release}/author-stage/handler.js`));
  console.log(id, "webpack/MF proxy", JSON.stringify(combine(full, staged, -1)));
  return full;
}

function scenarios(label: string, initial: Sizes) {
  const zero = { raw: 0, gzip: 0, brotli: 0 };
  const startup = combine(initial, warmup);
  const cold = combine(initial, records);
  const first = combine(startup, records);
  const historyAfterDetails = combine(first, history);
  const all = combine(historyAfterDetails, rename);
  console.log(
    label,
    JSON.stringify({ initial, startup, cold, repeatCold: cold, coldHistory: combine(initial, history), coldRename: combine(initial, rename) }),
  );
  console.log(label, JSON.stringify({ first, repeat: first, repeatIncrement: zero, historyAfterDetails, all }));
}

authoring();
const control = await host("control");
const consumer = await host("consumer");
console.log("workspace delta", JSON.stringify(combine(consumer, control, -1)));
const harness = await host("client");
const metadata = measure("definition.json", Buffer.from(discovery));
const document = measure("fixture HTML", Buffer.from(html));
const warmup = remote("warmup");
const records = remote("records");
const history = remote("historyRecords");
const rename = remote("rename");
scenarios("remotes only", { raw: 0, gzip: 0, brotli: 0 });
scenarios("consumer + definition", combine(consumer, metadata));
scenarios("fixture incl HTML + definition", combine(combine(harness, metadata), document));
