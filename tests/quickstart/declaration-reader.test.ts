import { expect, expectTypeOf, test } from "bun:test";
import { type JsonValue, type ParseFailure, type PluginDefinition, parsePluginDefinition, parsePluginPackage, type Result } from "@pylons/contracts";
import slug from "../../examples/host-plugin-quickstart/author/slugify-title/package.json" with { type: "json" };
import titleCase from "../../examples/host-plugin-quickstart/author/title-case/package.json" with { type: "json" };
import { definitionDigest } from "../../examples/host-plugin-quickstart/operator-catalog.js";

const declarations = [
  { authored: slug, digest: "d7f02462afaae9da98e3d610fc718b319d6168eac09fdfd613e167fcd691199f" },
  { authored: titleCase, digest: "211029787525582df0cf6820c682f0a1c9c93e103f8c674e9e9448109862041c" },
];

function assertFrozen(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const child of Object.values(value)) assertFrozen(child);
}

function requireDefinition(result: Result<PluginDefinition, ParseFailure>): PluginDefinition {
  if (!result.success) throw new Error(JSON.stringify(result));
  return result.data;
}

test.each(declarations)("both public roots yield the same frozen definition and approved digest: $authored.name", async ({ authored, digest }) => {
  const packageResult = parsePluginPackage(authored);
  expectTypeOf(packageResult).toEqualTypeOf<Result<PluginDefinition, ParseFailure>>();
  const definition = requireDefinition(packageResult);
  const canonicalResult = parsePluginDefinition(definition);
  expectTypeOf(canonicalResult).toEqualTypeOf<Result<PluginDefinition, ParseFailure>>();
  const reparsed = requireDefinition(canonicalResult);
  const { schemaVersion, displayName, ...declarations } = authored.pylons;
  expect<unknown>(definition).toEqual({
    schemaVersion,
    identity: { pluginId: authored.name, name: displayName, definitionVersion: authored.version },
    ...declarations,
  });
  expect(reparsed).toEqual(definition);
  expect(reparsed).not.toBe(definition);
  assertFrozen(packageResult);
  assertFrozen(canonicalResult);
  expect(await definitionDigest(definition)).toBe(digest);
  expect(await definitionDigest(reparsed)).toBe(digest);
  expect(parsePluginDefinition(authored)).toEqual(contractFailure([]));
  expect(parsePluginPackage(definition)).toEqual(contractFailure(["name"]));
});

function withMetadata(metadata: unknown) {
  return { ...slug, pylons: { ...slug.pylons, contributions: slug.pylons.contributions.map((action) => ({ ...action, metadata })) } };
}

function canonicalPackage(input: ReturnType<typeof withMetadata>): unknown {
  const { displayName, ...fields } = input.pylons;
  return { identity: { pluginId: input.name, name: displayName, definitionVersion: input.version }, ...fields };
}

test("both roots own detached JSON, including own __proto__ metadata, without changing its property order", () => {
  const node = { label: "original" };
  const metadata = { ["__proto__"]: node, constructor: "ordinary JSON", nested: [node] };
  const authored = withMetadata(metadata);
  const values = [parsePluginPackage(authored), parsePluginDefinition(canonicalPackage(authored))];
  const original = JSON.stringify(metadata);
  node.label = "changed";
  for (const result of values) {
    const snapshot: JsonValue | undefined = requireDefinition(result).contributions[0]?.metadata;
    expect(snapshot).not.toBe(metadata);
    expect(JSON.stringify(snapshot)).toBe(original);
    expect(Object.getOwnPropertyDescriptor(snapshot, "__proto__")).toEqual({
      value: { label: "original" },
      writable: false,
      enumerable: true,
      configurable: false,
    });
    expect(Object.getPrototypeOf(snapshot)).toBe(Object.prototype);
    assertFrozen(snapshot);
  }
});

test("both roots apply snapshot inspection and graph budgets before checking declaration syntax", () => {
  let getterCalls = 0;
  const accessor = {
    get privateValue() {
      getterCalls++;
      return "private-value";
    },
  };
  const throwingProxy = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error("private-trap");
      },
    },
  );
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  let deep: unknown = null;
  for (let index = 0; index < 65; index++) deep = [deep];
  for (const metadata of [
    { ["__proto__"]: { callback: () => 1 } },
    accessor,
    throwingProxy,
    cycle,
    new Date(),
    new Array(1),
    Object.assign([1], { extra: 2 }),
    { [Symbol("private")]: true },
    undefined,
    NaN,
    deep,
    "x".repeat(1_000_001),
    Array(10_001).fill(null),
  ]) {
    const authored = withMetadata(metadata);
    expectInvalidJson(parsePluginPackage(authored));
    expectInvalidJson(parsePluginDefinition(canonicalPackage(authored)));
  }
  expectInvalidJson(parsePluginPackage({ ...slug, description: accessor }));
  expect(getterCalls).toBe(0);
});

function expectInvalidJson(result: Result<PluginDefinition, ParseFailure>): void {
  expect(result).toEqual({ success: false, error: { code: "invalid-json", issues: [] } });
  assertFrozen(result);
}

function contractFailure(path: readonly (string | number)[], category: "syntax" | "coherence" = "syntax"): Result<never, ParseFailure> {
  return { success: false, error: { code: "invalid-contract", issues: [{ path, category }] } };
}

test("diagnostics stop at one deterministic issue and never expose rejected keys or values", () => {
  const definition = requireDefinition(parsePluginPackage(slug));
  const [action] = definition.contributions;
  if (!action) throw new Error("expected real title action");
  const badAction = { ...action, "private-key": "private-value" };
  const invalidDefinition = { ...definition, contributions: Array.from({ length: 100 }, () => badAction) };
  const result = parsePluginDefinition(invalidDefinition);
  expect(result).toEqual(contractFailure(["contributions", 0]));
  assertFrozen(result);
  const unknownKey = { ...slug, pylons: { ...slug.pylons, "private-key": "private-value", schemaVersion: 2 } };
  const failure = parsePluginPackage(unknownKey);
  expect(failure).toEqual(contractFailure(["pylons"]));
  assertFrozen(failure);
  const [extension] = slug.pylons.extensions;
  if (!extension) throw new Error("expected real title extension");
  const invalid = { ...extension, dependencies: [{ kind: "plugin", definition: { pluginId: "private/locator", definitionVersion: "1" }, required: true }] };
  const badReference = parsePluginPackage({ ...slug, pylons: { ...slug.pylons, extensions: [invalid, invalid] } });
  expect(badReference).toEqual(contractFailure(["pylons", "extensions", 0, "dependencies", 0, "definition", "pluginId"]));
  expect(parsePluginDefinition({ ...definition, contributions: [action, action] })).toEqual(contractFailure(["contributions"], "coherence"));
  expect(JSON.stringify([result, failure, badReference])).not.toContain("private");
});
