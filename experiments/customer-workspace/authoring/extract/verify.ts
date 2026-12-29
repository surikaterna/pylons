import { deepStrictEqual, equal, match, ok } from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { chdir, cwd } from "node:process";
import { extract } from "./index.ts";

function positives() {
  const first = extract();
  equal(JSON.stringify(first), JSON.stringify(extract()));
  const { definition, bindings } = first;
  ok(Object.isFrozen(definition));
  equal(definition.schemaVersion, 1);
  equal(definition.identity.definitionVersion, "0.1.0");
  deepStrictEqual(definition.dependencies, []);
  deepStrictEqual(
    bindings.map((item) => item.extensionId),
    ["records", "historyRecords", "warmup", "rename"],
  );
  equal(definition.extensions.length, bindings.length);
  for (const [index, item] of definition.extensions.entries()) {
    const capability = { capabilityId: `customers.${item.id}`, contractVersion: "1" };
    deepStrictEqual(item.hosts, ["browser"]);
    equal(item.hostContractVersion, "1");
    deepStrictEqual(item.dependencies, []);
    deepStrictEqual(item.provides, [capability]);
    deepStrictEqual(item.activation, item.id === "warmup" ? { kind: "startup" } : { kind: "demand-capability", capability });
    deepStrictEqual(bindings[index], {
      extensionId: item.id,
      artifactKey: item.artifactKey,
      capability,
      handler: { module: `./${item.id}.ts`, exportName: item.id },
    });
  }
  const [details, history, ink, rename] = definition.contributions;
  equal(details?.kind, "ghost:view");
  deepStrictEqual(details?.metadata, { title: "Customer details", requires: [bindings[0]?.capability] });
  deepStrictEqual(history?.metadata, { title: "Name history", requires: [bindings[1]?.capability] });
  equal(ink?.kind, "ghost:theme");
  deepStrictEqual(ink?.metadata, { tokens: { surface: "#ffffff", foreground: "#172033", accent: "#2648ad" } });
  for (const item of [details, history, ink]) ok(item && !("provider" in item));
  equal(rename?.kind, "ghost:action");
  deepStrictEqual(rename?.provider, bindings[3]?.capability);
  equal(extract("alternate.ts").bindings[0]?.capability.capabilityId, "counter.count");
}

function edit(file: string, transform: (text: string) => string, verify: () => void) {
  const original = readFileSync(file, "utf8");
  const changed = transform(original);
  ok(original !== changed);
  writeFileSync(file, changed);
  try {
    verify();
  } finally {
    writeFileSync(file, original);
  }
}

function rejects(reason: RegExp) {
  let result: ReturnType<typeof extract> | undefined;
  let failure: unknown;
  try {
    result = extract();
  } catch (error) {
    failure = error;
  }
  equal(result, undefined);
  ok(failure instanceof Error);
  match(failure.message, /^\w+\.ts:[1-9]\d*:[1-9]\d*: /);
  match(failure.message, reason);
  if (/declare service|TS2322/.test(failure.message)) console.log("Diagnostic:", failure.message);
  ok(!("definition" in failure || "bindings" in failure));
}

function negatives() {
  const cases: [string, string, RegExp][] = [
    ["./ghost.ts", "./fake.ts", /from .\/ghost.ts/],
    ["defineService,", "defineService as other,", /aliases/],
    ["./records.ts", "../records.ts", /sibling module/],
    ["./records.ts", "./sub/../records.ts", /sibling module/],
    ["./records.ts", "./rename.ts", /sibling module/],
    ['id: "customers"', 'id: "a", id: "b"', /duplicate id/],
    ["customers", "x".repeat(65), /63 letters/],
    ["0.1.0", "01.2.3", /major.minor.patch/],
    ["#ffffff", "red", /RRGGBB/],
    ['id: "rename"', 'id: "records"', /duplicate ID/],
    ['id: "history"', 'id: "details"', /duplicate ID/],
    ['["records"]', '["rename"]', /declare service/],
    ['["records"]', '["records", "records"]', /duplicate ID/],
    ['["records"]', `[${'"x",'.repeat(33)}]`, /32 items/],
    ['["records"]', '[...["records"]]', /string literal/],
    ['"Customer details"', "`template`", /string literal/],
    ["title:", '["title"]:', /plain field/],
    ["services:", "...{}, services:", /plain field/],
    ["handler: rename", "handler: async () => 1", /named handler/],
    ["handler: rename", 'handler: rename, url: "x"', /use only/],
    ["startup: true", "startup: false", /startup: true/],
    ["defineView({", "defineView?.({", /directly/],
    ["export const", 'throw Error("declaration evaluated"); export const', /only imports/],
    ["export const", "// @ts-nocheck\nexport const", /directives/],
    ["export const", "/// <reference path='./other.ts' />\nexport const", /directives/],
    ["export const", "  /// <reference path='' />\nexport const", /^plugin\.ts:7:3: remove malformed compiler directive/],
    ["customers", "x".repeat(32768), /32768 bytes/],
  ];
  for (const [before, after, reason] of cases)
    edit(
      "plugin.ts",
      (text) => text.replace(before, after),
      () => rejects(reason),
    );
}

function directiveChecks() {
  edit(
    "plugin.ts",
    (text) => `// header\n  /// <reference path='' />\n${text}`,
    () => rejects(/^plugin\.ts:2:3: remove malformed compiler directive/),
  );
  for (const comment of [
    "/** @jsxImportSource example */",
    "/** @jsxRuntime automatic */",
    "/** @jsx h */",
    "/* @jsxFrag Fragment */",
    "/**\n * @JSXImportSource example\n */",
    "// @ts-check: enabled",
  ])
    edit(
      "plugin.ts",
      (text) => `${comment}\n${text}`,
      () => rejects(/plugin.ts:1:1: remove compiler directives/),
    );
  edit(
    "plugin.ts",
    (text) => `// @ts-checklist\n// @ts-nocheck-extra\n/** @jsxFactory example */\n/// <example />\n${text}`,
    () => equal(extract().bindings.length, 4),
  );
}

function preflightChecks() {
  const cases: [string, RegExp][] = [
    ['await import("./historyRecords.ts");', /warmup.ts:2:9: remove dynamic imports/],
    ['const declaration = import("./plugin.ts"); await declaration;', /remove dynamic imports/],
    ['await (async () => import("./" + "records.ts"))();', /remove dynamic imports/],
    ['void ({} as typeof import("./plugin.ts"));', /remove dynamic imports/],
    [`"x"${".trim()".repeat(3000)};`, /warmup.ts:2:\d+: simplify expressions/],
    [`${"(".repeat(9000)}true${")".repeat(9000)};`, /warmup.ts:1:1: cannot parse source/],
    ["const broken = ;", /warmup.ts:2:\d+: TS\d+/],
    ["// @ts-ignore\n", /directives/],
    ["/*\n @ts-expect-error */\n", /directives/],
  ];
  for (const [statement, reason] of cases)
    edit(
      "warmup.ts",
      (text) => text.replace("return", `${statement} return`),
      () => rejects(reason),
    );
  edit(
    "contracts.ts",
    (text) => `${text}\nexport type Deep = string${"[]".repeat(3000)};`,
    () => rejects(/contracts.ts:\d+:\d+: simplify expressions/),
  );
  edit(
    "plugin.ts",
    (text) => text.replace('"Customer details"', '"Message @ts-team"'),
    () => {
      const { definition, bindings } = extract();
      deepStrictEqual(definition.contributions[0]?.metadata, { title: "Message @ts-team", requires: [bindings[0]?.capability] });
    },
  );
  edit(
    "warmup.ts",
    (text) => text.replace("return", 'void "// @ts-ignore"; void "/// <reference />"; return'),
    () => equal(extract().bindings.length, 4),
  );
}

function moduleFailures() {
  for (const file of ["ghost.ts", "definitions.ts"])
    edit(
      file,
      (text) => `${text}\n`,
      () => rejects(/reviewed helper/),
    );
  edit(
    "warmup.ts",
    (text) => `throw Error("module evaluated");\n${text}`,
    () => rejects(/warmup.ts:1:1: put one named/),
  );
  edit(
    "records.ts",
    (text) => text.replace("./contracts.ts", "./sub/../contracts.ts"),
    () => rejects(/import only types/),
  );
  edit(
    "rename.ts",
    (text) => text.replace("async ", ""),
    () => rejects(/async function/),
  );
  edit(
    "records.ts",
    (text) => text.replace('"Ada"', "42"),
    () => rejects(/records.ts:4:\d+: TS2322/),
  );
}

function changes() {
  edit(
    "plugin.ts",
    (text) => text.replace("customers", "clients"),
    () => {
      const { definition, bindings } = extract();
      equal(definition.identity.pluginId, "clients");
      equal(bindings[0]?.capability.capabilityId, "clients.records");
      deepStrictEqual(definition.contributions[0]?.metadata, { title: "Customer details", requires: [bindings[0]?.capability] });
      deepStrictEqual(definition.contributions[3]?.provider, bindings[3]?.capability);
    },
  );
  edit(
    "warmup.ts",
    (text) => text.replace("return { ready: true };", 'throw Error("handler evaluated");'),
    () => equal(extract().bindings.length, 4),
  );
}

const root = cwd();
if (!tmpdir().startsWith("/var/tmp/customer-author.")) throw Error("run through authoring/check.sh extract");
const scratch = mkdtempSync(`${tmpdir()}/customer-extract.`);
try {
  for (const name of readdirSync(root)) {
    if (name.endsWith(".ts")) copyFileSync(name, `${scratch}/${name}`);
  }
  chdir(scratch);
  positives();
  changes();
  negatives();
  directiveChecks();
  preflightChecks();
  moduleFailures();
  console.log("RC2 static extraction, edits, non-evaluation and rejection checks passed");
} finally {
  chdir(root);
  rmSync(scratch, { recursive: true, force: true });
}
