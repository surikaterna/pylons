import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ts from "typescript";
import { extract } from "../../packages/authoring/src/index.js";
import { check } from "../../packages/authoring/src/source.js";

const tools = 'import { definePlugin, defineService } from "@pylons/authoring";';
const paint = `${tools}
import { shade } from "./shade.ts";
export const plugin = definePlugin({
  id: "palette", name: "Palette", version: "1.2.3",
  services: [defineService({ id: "dark", handler: shade })],
  contributions: [],
});`;
const shade = "export async function shade({ value }: { value: number }) { return value < 128; }";
const audio = `${tools}
import { tune } from "./tune.ts";
import { prime } from "./prime.ts";
export const plugin = definePlugin({
  id: "radio", name: "Radio", version: "2.0.0",
  services: [
    defineService({ id: "warm", handler: prime, startup: true }),
    defineService({ id: "fm", handler: tune }),
  ], contributions: [],
});`;

function fixture(run: (entry: string, write: (file: string, body: string | Buffer) => void) => void) {
  const dir = mkdtempSync(join(tmpdir(), "service-author-"));
  const write = (file: string, body: string | Buffer) => writeFileSync(join(dir, file), body);
  try {
    write("colors.ts", paint);
    write("shade.ts", shade);
    run(join(dir, "colors.ts"), write);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("extracts deterministic relative bindings from unrelated entries without evaluating handlers", () => {
  fixture((entry, write) => {
    write("tsconfig.json", "not a project");
    write("authoring.ts", 'throw Error("forged");');
    const first = extract(entry);
    expect(extract(entry)).toEqual(first);
    const capability = { capabilityId: "palette.dark", contractVersion: "1" };
    expect(first.bindings).toEqual([{ extensionId: "dark", artifactKey: "palette.dark", capability, handler: { module: "./shade.ts", exportName: "shade" } }]);
    expect(first.definition.extensions[0]?.activation).toEqual({ kind: "demand-capability", capability });
    write("radio.ts", audio);
    write("prime.ts", 'export async function prime(): Promise<void> { throw Error("not called"); }');
    write("tune.ts", "export async function tune(frequency: number) { return String(frequency); }");
    const second = extract(join(entry, "..", "radio.ts"));
    expect(second.definition.identity).toEqual({ pluginId: "radio", name: "Radio", definitionVersion: "2.0.0" });
    expect(second.definition.schemaVersion).toBe(1);
    expect(second.definition.contributions).toEqual([]);
    expect(second.definition.extensions.map((item) => item.activation.kind)).toEqual(["startup", "demand-capability"]);
    expect(second.bindings.map((item) => item.handler.exportName)).toEqual(["prime", "tune"]);
  });
});

test("the reviewed declarations preserve literal IDs, input and promised result", () => {
  const file = (name: string, text: string) => ts.createSourceFile(`/author/${name}.ts`, text, ts.ScriptTarget.ES2022, true);
  const probe = (body: string) => check(file("colors", `${paint}\n${body}`), [file("shade", shade)]);
  probe(`plugin.id satisfies "palette";
    plugin.services[0].id satisfies "dark";
    plugin.services[0].handler({ value: 1 }) satisfies Promise<boolean>;`);
  expect(() => probe('plugin.services[0].handler({ value: "bad" });')).toThrow(/TS2322/);
  expect(() => probe("plugin.services[0].handler({ value: 1 }) satisfies Promise<number>;")).toThrow(/TS1360/);
});

test("never runs module initializers, even when rejecting a handler", () => {
  fixture((entry, write) => {
    const marker = `authoring:${entry}`;
    write("shade.ts", `Reflect.set(globalThis, ${JSON.stringify(marker)}, true);\n${shade}`);
    try {
      expect(() => extract(entry)).toThrow(/^shade\.ts:1:1: put one named async function/);
      expect(Reflect.has(globalThis, marker)).toBe(false);
    } finally {
      Reflect.deleteProperty(globalThis, marker);
    }
  });
});

test("rejects aliases, indirection, duplicate declarations, forged helpers and noncanonical imports", () => {
  fixture((entry, write) => {
    write("fake.ts", "export declare function definePlugin(value: unknown): unknown;");
    const cases = [
      paint.replace("@pylons/authoring", "./fake.ts"),
      paint.replace("@pylons/authoring", "pylons:authoring"),
      paint.replace("definePlugin,", "definePlugin as other,"),
      paint.replace("{ shade }", "{ shade as run }"),
      paint.replace("{ shade }", "* as shade"),
      paint.replace("./shade.ts", "../shade.ts"),
      paint.replace("./shade.ts", "./sh\\u0061de.ts"),
      paint.replace('from "./shade.ts"', "from 42"),
      paint.replace("export const", "const other = shade; export const"),
      paint.replace("export const plugin", "export default"),
      paint.replace("definePlugin({", "definePlugin?.({"),
      paint.replace("handler: shade", "handler: (shade)"),
      paint.replace('id: "dark"', 'id: "dark", id: "light"'),
      paint.replace('id: "dark"', 'id: "dark", startup: false'),
      paint.replace('id: "dark"', 'id: "da" + "rk"'),
      paint.replace("})]", '}), defineService({ id: "dark", handler: shade })]'),
      paint.replace("})]", '}), defineService({ id: "light", handler: shade })]'),
      paint.replace("contributions: []", "contributions: [{}]"),
      `throw Error("must not execute");\n${paint}`,
      `/// <reference types="bun" />\n${paint}`,
      `/// <reference lib="dom" />\n${paint}`,
      `/// <reference path="./fake.ts" />\n${paint}`,
      `// @ts-nocheck\n${paint}`,
    ];
    for (const body of cases) {
      write("colors.ts", body);
      expect(() => extract(entry), body).toThrow(/^colors\.ts:\d+:\d+:/);
    }
  });
});

test("rejects escaped identifiers at their source spelling, including mixed escapes for this", () => {
  fixture((entry, write) => {
    write("shade.ts", "export async function shade(this: { label: string }) { return this.label; }");
    expect(() => extract(entry)).toThrow(/^shade\.ts:1:1: accept zero or one required input without generics$/);
    for (const body of [
      String.raw`export async function shade(th\u0069s: { label: string }) { return this.label; }`,
      String.raw`export async function shade(t\u0068i\u{73}: {label:string}) {return t\u0068i\u{73}.label;}`,
    ]) {
      write("shade.ts", body);
      expect(() => extract(entry), body).toThrow(/^shade\.ts:1:29: write identifiers without escapes$/);
    }
    write("shade.ts", shade);
    write("colors.ts", paint.replace("name:", String.raw`n\u0061me:`));
    expect(() => extract(entry)).toThrow(/^colors\.ts:4:18: write identifiers without escapes$/);
  });
});

test("allows literal Unicode bindings and escapes in strings and comments", () => {
  fixture((entry, write) => {
    write("colors.ts", paint.replace("Palette", String.raw`P\u0061lette`));
    write("shade.ts", 'export async function shade({ /* \\u0061 */ 値 }: { 値: string }) { return 値 === "\\u{73}"; }');
    expect(extract(entry).definition.identity.name).toBe("Palette");
  });
});

test("rejects invalid signatures, imports, suppressions, ambient globals and bad returns at source", () => {
  fixture((entry, write) => {
    for (const body of [
      "export function shade() { return Promise.resolve(1); }",
      "export async function* shade() {}",
      "export async function shade(a: number, b: string) { return a + b; }",
      "export async function shade<T>(a: T) { return a; }",
      `import type { Other } from "./other.ts";\n${shade}`,
      'export async function shade() { return import("./other.ts"); }',
      'export async function shade(a: import("./other.ts").Other) { return a; }',
      "export async function shade() {\n// @ts-ignore\nreturn missing; }",
      "export async function shade() { return process.env; }",
      "export async function shade(input) { return input; }",
      "export async function shade(input: any) { return input; }",
      "export async function shade() { return (; }",
    ]) {
      write("shade.ts", body);
      expect(() => extract(entry), body).toThrow(/^shade\.ts:\d+:\d+:/);
    }
    write("shade.ts", "export async function shade(): Promise<string> {\n  return 3;\n}");
    expect(() => extract(entry)).toThrow(/^shade.ts:2:3: TS2322/);
  });
});

test("refuses symlinks, oversized files and invalid UTF-8", () => {
  fixture((entry, write) => {
    const handler = join(entry, "..", "shade.ts");
    write("shade.ts", Buffer.from([255]));
    expect(() => extract(entry)).toThrow(/shade.ts:1:1:.*UTF-8/);
    write("shade.ts", shade.padEnd(32769));
    expect(() => extract(entry)).toThrow(/shade.ts:1:1:.*32768/);
    write("real.ts", shade);
    rmSync(handler);
    symlinkSync("real.ts", handler);
    expect(() => extract(entry)).toThrow(/shade.ts:1:1:.*non-symlink/);
    symlinkSync("colors.ts", join(entry, "..", "alias.ts"));
    expect(() => extract(join(entry, "..", "alias.ts"))).toThrow(/alias.ts:1:1:.*non-symlink/);
  });
});
