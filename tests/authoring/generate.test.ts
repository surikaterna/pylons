import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { emitUnit } from "../../packages/authoring/src/factory.js";
import { extract, generate, generateWithClients } from "../../packages/authoring/src/index.js";
import { readPlugin } from "../../packages/authoring/src/reader.js";

const entryText = `import { definePlugin, defineService } from "@pylons/authoring";
import { factory } from "./factory.ts";
import { prime } from "./prime.ts";
export const plugin = definePlugin({
  id: "radio", name: "Radio", version: "2.0.0",
  services: [
    defineService({ id: "warm", handler: prime, startup: true }),
    defineService({ id: "fm", handler: factory }),
  ], contributions: [],
});`;
const prime = "export async function prime(): Promise<null> { return null; }";
const handler = `export async function factory(input: { signal: { hz: number; on: boolean }; name: string; tag: null }) {
  return { nested: { ok: input.signal.on, channel: input.name }, value: input.signal.hz };
}`;

function fixture<T>(run: (entry: string, dir: string) => T) {
  const dir = mkdtempSync(join(process.cwd(), "generation-"));
  const entry = join(dir, "entry.ts");
  try {
    writeFileSync(entry, entryText);
    writeFileSync(join(dir, "prime.ts"), prime);
    writeFileSync(join(dir, "factory.ts"), handler);
    return run(entry, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const item = `{ id: "panel", kind: "unfamiliar.v2:status-tab", required: true, requires: ["fm"], metadata: { title: "Radio" } }`;
const list = (size: number) => `[${Array.from({ length: size }, (_, i) => item.replace("panel", `panel${size - i}`)).join(",")}]`;

test("reports invalid metadata at the key rather than its initializer", () => {
  fixture((entry) => {
    writeFileSync(entry, entryText.replace("[]", `[${item.replace("title:", "\n  _title:\n    ")}]`));
    expect(() => extract(entry)).toThrow(/^entry\.ts:10:3: use short ASCII metadata field names/);
  });
});

test("opaque contributions preserve order and only change the definition's contribution list", () => {
  fixture((entry) => {
    const empty = generateWithClients(entry);
    expect(empty.definition.contributions).toEqual([]);
    writeFileSync(entry, entryText.replace("[]", list(32)));
    const enriched = generateWithClients(entry);
    const { contributions } = enriched.definition;
    expect(contributions.map(({ id }) => id)).toEqual(Array.from({ length: 32 }, (_, i) => `panel${32 - i}`));
    expect(contributions[0]).toEqual({
      id: "panel32",
      kind: "unfamiliar.v2:status-tab",
      required: true,
      metadata: { data: { title: "Radio" }, requires: [{ capabilityId: "radio.fm", contractVersion: "1" }] },
    });
    expect(JSON.stringify(enriched)).toBe(JSON.stringify({ ...empty, definition: { ...empty.definition, contributions } }));
    expect(JSON.stringify(generate(entry).units)).toBe(JSON.stringify(empty.units));
  });
});

function rejectedLists(call: string) {
  const fields = ["...other", "title", '["title"]: "ok"', `get title() { return ${call}; }`, 'title: "a", title: "b"', '__proto__: "x"'];
  fields.push(Array.from({ length: 33 }, (_, i) => `k${i}: "v"`).join(","));
  const values = ["other", call, "{}", "42", "`text`", '" "', '"a\\nb"', '"a\\u200bb"', `"${"x".repeat(257)}"`];
  const invalid = [
    item.replace("panel", "fm"),
    item.replace("panel", "bad id"),
    item.replace("id:", 'id: "other", id:'),
    item.replace("kind:", 'provider: "other", kind:'),
    item.replace("unfamiliar.v2:status-tab", "plain"),
    item.replace("status-tab", "a:b"),
    item.replace("required: true,", ""),
    item.replace("true", '"true"'),
    item.replace('requires: ["fm"],', ""),
    item.replace('["fm"]', "[]"),
    item.replace('["fm"]', '["fm", "fm"]'),
    item.replace('"fm"', '"warm"'),
    item.replace('"fm"', '"ffm"'),
    item.replace('"fm"', '"radio.fm"'),
    item.replace('"fm"', "indirect"),
    item.replace("true", call),
    item.replace("id:", "...other, id:"),
    item.replace("id:", '["id"]:'),
    item.replace("id:", "id "),
    item.replace('{ title: "Radio" }', "other"),
    ...fields.map((field) => item.replace('title: "Radio"', field)),
    ...values.map((value) => item.replace('"Radio"', value)),
  ];
  return ["indirect", "[indirect]", "[...items]", `[${item}, ${item}]`, list(33), ...invalid.map((value) => `[${value}]`)];
}

test("rejects malformed, indirect and executable contributions without evaluation", () => {
  fixture((entry) => {
    const invalid = rejectedLists(`Reflect.set(globalThis, ${JSON.stringify(entry)}, true)`);
    try {
      for (const value of invalid) {
        writeFileSync(entry, entryText.replace("[]", value));
        expect(() => extract(entry), value).toThrow(/^entry\.ts:\d+:\d+:/);
        expect(Reflect.has(globalThis, entry)).toBe(false);
      }
    } finally {
      Reflect.deleteProperty(globalThis, entry);
    }
  });
});

function typecheck(dir: string, units: ReturnType<typeof generate>["units"]) {
  const roots = units.map(({ entry, sources }) => {
    const root = mkdtempSync(join(dir, "unit-"));
    for (const [path, text] of Object.entries(sources)) writeFileSync(join(root, path), text);
    return join(root, entry);
  });
  const program = ts.createProgram(roots, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    types: [],
    lib: ["lib.es2022.d.ts"],
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    verbatimModuleSyntax: true,
    allowImportingTsExtensions: true,
    noEmit: true,
  });
  expect(ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "))).toEqual([]);
}

test("isolated factories follow service order, not import order, and use only captured sources", () => {
  const generated = fixture((entry, dir) => {
    const result = generate(entry);
    const { units, ...description } = result;
    expect(description).toEqual(extract(entry));
    expect(description.definition.extensions.map((item) => item.activation.kind)).toEqual(["startup", "demand-capability"]);
    expect(units.map((unit) => unit.binding)).toEqual(description.bindings);
    const [warm, fm] = units;
    if (!warm || !fm) throw Error("missing unit");
    const zero = warm.sources[warm.entry];
    expect(zero).toContain('import { prime as runHandler } from "./prime.ts"');
    expect(zero).toContain("await runHandler()");
    expect(zero).toContain("validInput(value: unknown): value is null");
    expect(zero).toContain(JSON.stringify(warm.binding.capability));
    const source = fm.sources[fm.entry];
    expect(source).toContain('import { factory as runHandler } from "./factory.ts"');
    expect(source).toContain("await runHandler(input)");
    expect(source).toContain('validResultObject0(value["nested"])');
    expect(source).toContain('Object.hasOwn(value, "ok")');
    expect(source).toContain('Number.isFinite(value["hz"])');
    expect(source).toContain(JSON.stringify(fm.binding.capability));
    expect(Object.keys(fm.sources).sort()).toEqual(["./factory.generated.ts", "./factory.ts"]);
    const snapshot = readPlugin(entry);
    writeFileSync(join(dir, "factory.ts"), "broken");
    rmSync(join(dir, "prime.ts"));
    expect(description.bindings.map((item) => emitUnit(snapshot, item))).toEqual(units);
    expect(fm.sources["./factory.ts"]).toBe(handler);
    expect(warm.sources["./prime.ts"]).toBe(prime);
    typecheck(dir, units);
    return result;
  });
  expect(fixture((entry) => generate(entry))).toEqual(generated);
}, 30000);

test("external property diagnostics stay at the nearest handler declaration", () => {
  fixture((entry, dir) => {
    const status = 'Pick<PromiseFulfilledResult<string>, "status">';
    const path = join(dir, "prime.ts");
    writeFileSync(
      path,
      `export async function prime(
  _input: ${status}
): Promise<null> { return null; }`,
    );
    expect(() => generate(entry)).toThrow(/^prime\.ts:2:3: use string,/);

    writeFileSync(
      path,
      `export async function prime(): Promise<{
  nested: {
    outcome: ${status};
  };
}> { return { nested: { outcome: { status: "fulfilled" } } }; }`,
    );
    expect(() => generate(entry)).toThrow(/^prime\.ts:3:5: use string,/);
  });
});

test("unsupported checked shapes fail only at generation, with a handler location", () => {
  fixture((entry, dir) => {
    const inputs = [
      '"one"',
      "true",
      "1",
      "number | null",
      "string[]",
      "Date",
      "{ x?: number }",
      "{ [key: string]: number }",
      "unknown",
      "never",
      "void",
      "{}",
      "{ x: { y: { z: { a: { b: { c: { d: string } } } } } } }",
    ];
    const cases = inputs.map((type) => `(_input: ${type}): Promise<number> { return 1; }`);
    cases.push(
      '(): Promise<"one"> { return "one"; }',
      "(): Promise<void> {}",
      "(): Promise<never> { throw Error(); }",
      '() { return JSON.parse("null"); }',
      "() { return new class { x = 1; }(); }",
      "() { return { flag: true } as const; }",
    );
    for (const declaration of cases) {
      writeFileSync(join(dir, "prime.ts"), `export async function prime${declaration}`);
      expect(extract(entry).bindings).toHaveLength(2);
      expect(() => generate(entry)).toThrow(/^prime\.ts:1:\d+: (use|simplify)/);
    }
  });
}, 60000);
