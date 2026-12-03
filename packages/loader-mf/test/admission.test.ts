import { expect, test } from "bun:test";
import { type ArtifactLoader, snapshotJson } from "@pylons/contracts";
import { fixture } from "../../../scripts/loader-fixture.js";
import { admit } from "../src/admission.js";
import { loader } from "../src/loader.js";
import { selector } from "../src/selector.js";

const denied = { success: false, error: { code: "denied" } } satisfies Awaited<ReturnType<ArtifactLoader["load"]>>;
const factoryModule = { factory: { activate() {} } };

function setup(name: string) {
  const { options, request } = fixture("https://approved.invalid", "server", "a".repeat(64), name);
  const original = options.mappings[0];
  if (!original) throw new Error("missing-mapping");
  const mapping = { ...original, container: name.replaceAll("-", "_") };
  return { options: { ...options, mappings: [mapping] }, request, mapping };
}

test("unchecked options deny before evaluation, including values that used to coerce or pass membership checks", async () => {
  const { options, request, mapping } = setup("unchecked-options");
  let calls = 0;
  const variants = [
    { ...options, operatorId: ["fixture-operator"] },
    { ...options, trustedOperatorIds: "fixture-operator" },
    { ...options, trustedPublisherIds: "fixture-publisher" },
    { ...options, mappings: { 0: mapping, length: 1 } },
    { ...options, mappings: [{ ...mapping, host: "unknown" }] },
    { ...options, mappings: [{ ...mapping, publisherId: ["fixture-publisher"] }] },
    { ...options, mappings: [{ ...mapping, exportName: ["factory"] }] },
    { ...options, mappings: [{ ...mapping, executableFiles: { 0: mapping.binding.locator, length: 1 } }] },
    { ...options, mappings: [{ ...mapping, definition: { ...mapping.definition, extensions: [] } }] },
    { ...options, mappings: [{ ...mapping, binding: { ...mapping.binding, locator: ["https://approved.invalid/server.js"] } }] },
    { ...options, mappings: [{ ...mapping, binding: { ...mapping.binding, artifactVersion: "v".repeat(129) } }] },
    { ...options, mappings: [{ ...mapping, binding: { ...mapping.binding, loaderId: "not an identifier" } }] },
    { ...options, mappings: [{ ...mapping, binding: { ...mapping.binding, integrity: { ...mapping.binding.integrity, extra: true } } }] },
    { ...options, mappings: [{ ...mapping, binding: { ...mapping.binding, locator: "blob:https://approved.invalid/entry" } }] },
    { ...options, limits: { ...options.limits, timeoutMilliseconds: 2147483648 } },
  ];
  for (const unchecked of variants) {
    expect(admit(unchecked)).toBeUndefined();
    const actual: ArtifactLoader = Reflect.apply(loader, undefined, [
      unchecked,
      ["server"],
      async () => {
        calls++;
        return factoryModule;
      },
    ]);
    expect(await actual.load(request)).toEqual(denied);
  }
  expect(calls).toBe(0);
});

test("exact selector ignores object order but denies altered definitions, extensions, bindings and unchecked representations", async () => {
  const { options, request, mapping } = setup("exact-selector");
  const definition = { ...request.definition, configurationSchema: { list: [0, 1], nested: { a: 1, b: 2 } } };
  let calls = 0;
  const actual = loader({ ...options, mappings: [{ ...mapping, definition }] }, ["server"], async () => {
    calls++;
    return factoryModule;
  });
  let reads = 0;
  const accessor = Object.defineProperty({ ...request.binding }, "locator", {
    get() {
      reads++;
      return request.binding.locator;
    },
  });
  const exact = { ...request, definition };
  for (const unchecked of [
    { ...exact, definition: { ...definition, configurationSchema: { ...definition.configurationSchema, list: [1, 0] } } },
    { ...exact, definition: { ...definition, configurationSchema: { nested: { a: 1, b: 3 }, list: [0, 1] } } },
    { ...exact, extension: { ...request.extension, extra: true } },
    { ...exact, extension: { ...request.extension, hosts: [...request.extension.hosts].reverse() } },
    { ...exact, binding: { ...request.binding, extra: undefined } },
    { ...exact, binding: { ...request.binding, integrity: { ...request.binding.integrity, extra: true } } },
    { ...exact, binding: accessor },
    { ...exact, binding: Object.create(request.binding) },
    { ...exact, binding: { ...request.binding, [Symbol("extra")]: 1 } },
    { ...exact, cancellation: { cancelled: false } },
  ]) {
    const result: unknown = await Reflect.apply(actual.load, actual, [unchecked]);
    expect(result).toEqual(denied);
  }
  expect(reads).toBe(0);
  expect(calls).toBe(0);
  expect((await actual.load({ ...exact, definition: { ...definition, configurationSchema: { nested: { b: 2, a: 1 }, list: [0, 1] } } })).success).toBe(true);
  expect(calls).toBe(1);
});

test.each([
  { approved: "-0", changed: "0", name: "negative-zero" },
  { approved: "0", changed: "-0", name: "positive-zero" },
])("selector denies a flipped $name before reservation or evaluation", async ({ approved, changed, name }) => {
  const { options, request, mapping } = setup(name);
  const configurationSchema = snapshotJson(JSON.parse(`{"nested":[{"numeric":${approved},"label":"unchanged"}],"enabled":true}`));
  const definition = { ...mapping.definition, configurationSchema };
  const rival = { ...mapping.binding, artifactVersion: "2" };
  const approval = { ...mapping, definition };
  const mappings = [approval, { ...approval, binding: rival }];
  let calls = 0;
  const actual = loader({ ...options, mappings }, ["server"], async () => {
    calls++;
    return factoryModule;
  });

  const flipped = snapshotJson(JSON.parse(`{"nested":[{"numeric":${changed},"label":"unchanged"}],"enabled":true}`));
  expect(await actual.load({ ...request, definition: { ...definition, configurationSchema: flipped } })).toEqual(denied);
  expect(calls).toBe(0);

  // A rival artifact version can load only if the denied request left no terminal reservation.
  const reordered = snapshotJson(JSON.parse(`{"enabled":true,"nested":[{"label":"unchanged","numeric":${approved}}]}`));
  expect((await actual.load({ ...request, binding: rival, definition: { ...definition, configurationSchema: reordered } })).success).toBe(true);
  expect(calls).toBe(1);
});

test("selector keeps JSON types, escaped keys and nested delimiters distinct", () => {
  const values = [
    "-0",
    "0",
    '"-0"',
    '"0"',
    "null",
    '"null"',
    "false",
    '"false"',
    "[]",
    "{}",
    '"[]"',
    '"{}"',
    '["a,b"]',
    '["a","b"]',
    '{"x\\":0,\\"y":1}',
    '{"x":0,"y":1}',
    '{"__proto__":null}',
    '"\\ud800"',
    '"\\\\ud800"',
    '"\\u0000"',
    '"\\\\u0000"',
  ];
  const keys = values.map((value) => selector("server", snapshotJson(JSON.parse(value)), null, null));
  expect(new Set(keys).size).toBe(values.length);
});

test("duplicate selector stays denied without affecting an independently selected extension", async () => {
  const { options, mapping, request } = setup("unique-selector");
  const other = { ...request.extension, id: "other-extension" };
  const definition = { ...mapping.definition, extensions: [request.extension, other] };
  const shared = { ...mapping, definition };
  const binding = { ...mapping.binding, extensionId: other.id };
  let calls = 0;
  const actual = loader(
    { ...options, mappings: [shared, { ...shared, container: "another_container" }, shared, { ...shared, binding }] },
    ["server"],
    async () => {
      calls++;
      return factoryModule;
    },
  );
  expect(await actual.load({ ...request, definition })).toEqual(denied);
  expect(calls).toBe(0);
  expect((await actual.load({ ...request, definition, binding, extension: other })).success).toBe(true);
  expect(calls).toBe(1);
});

test("admission owns detached frozen values, and neither policy nor mapping mutation redirects a request", async () => {
  const { options, mapping, request } = setup("detached-mapping");
  const metadata = { nested: { grant: "original" } };
  const approval = { ...mapping, definition: { ...mapping.definition, configurationSchema: metadata } };
  const original = { ...request, definition: structuredClone(approval.definition), binding: structuredClone(approval.binding) };
  const limits = { ...options.limits };
  const evaluations: unknown[] = [];
  const actual = loader({ ...options, limits, mappings: [approval] }, ["server"], async (received, policy) => {
    evaluations.push([received, policy.limits]);
    expect([received, received.binding, received.binding.integrity, received.executableFiles, received.definition, policy.limits].every(Object.isFrozen)).toBe(
      true,
    );
    return factoryModule;
  });
  metadata.nested.grant = "changed";
  approval.container = "unapproved_container";
  approval.binding = { ...approval.binding, locator: "https://approved.invalid/alternate.js" };
  approval.executableFiles = [approval.binding.locator];
  limits.maximumBytes = 1;
  expect(await actual.load({ ...request, definition: approval.definition, binding: approval.binding })).toEqual(denied);
  expect(evaluations).toHaveLength(0);
  expect((await actual.load(original)).success).toBe(true);
  expect(evaluations).toEqual([[{ ...mapping, definition: original.definition }, options.limits]]);
});
