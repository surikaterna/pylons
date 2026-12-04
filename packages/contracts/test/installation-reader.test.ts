import { expect, test } from "bun:test";
import { type ParseFailure, parseConfigSideband, parseInstallationInventory, parseResolvedPlan, type Result } from "../src/index.js";
import { binding, config, definition, extension, inventory, plan } from "./fixtures.js";

function assertFrozen(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const entry of Object.values(value)) assertFrozen(entry);
}

function failure(path: readonly (string | number)[], category: "syntax" | "coherence" = "syntax"): Result<never, ParseFailure> {
  return { success: false, error: { code: "invalid-contract", issues: [{ path, category }] } };
}

const invalidJson: Result<never, ParseFailure> = { success: false, error: { code: "invalid-json", issues: [] } };

test("v3 plans normalize envelope order and own deeply frozen records and arbitrary JSON", () => {
  const { inventory: installs, provenance } = plan(true);
  const shared = { ["__proto__"]: { untouched: true }, constructor: "plain", "private-key": [null, 1, false] };
  const sideband = { ...config(), values: [shared, null, shared] };
  const metadata = { ...definition(true), configurationSchema: shared };
  const input = { provenance, configs: [sideband], definitions: [metadata], inventory: installs, schemaVersion: 3 };
  const result = parseResolvedPlan(input);
  if (!result.success) throw new Error("plan rejected");
  expect(Object.keys(result.data)).toEqual(["schemaVersion", "inventory", "definitions", "configs", "provenance"]);
  expect(Object.keys(result.data.inventory)).toEqual(["schemaVersion", "revision", "installations"]);
  expect(Object.keys(result.data.configs[0] ?? {})).toEqual(["schemaVersion", "revision", "definition", "values"]);
  expect(JSON.stringify(result.data)).toBe(JSON.stringify({ schemaVersion: 3, inventory: installs, definitions: [metadata], configs: [sideband], provenance }));
  assertFrozen(result);
  expect(result.data).not.toBe(input);
  expect(result.data.inventory).not.toBe(installs);
  expect(result.data.inventory.installations[0]?.operatorBindings[0]).not.toBe(binding);
  expect(result.data.provenance).not.toBe(provenance);
  input.configs.length = 0;
  expect(result.data.configs).toHaveLength(1);
  const values = result.data.configs[0]?.values;
  if (!Array.isArray(values)) throw new Error("values not preserved");
  expect(values[1]).toBeNull();
  expect(values[0]).not.toBe(values[2]);
  expect(values[0]).not.toBe(shared);
  expect(Object.hasOwn(values[0], "__proto__")).toBe(true);
  shared["private-key"].push(2);
  expect(JSON.stringify(values)).not.toContain(",2]");
  expect(result.data.definitions[0]?.configurationSchema).not.toBe(shared);
});

test("first error is bounded, redacted and stable across multiple malformed records", () => {
  const base = inventory(true);
  const invalid = { ...base, "private-key": "private-value", enabled: null };
  const redacted = parseInstallationInventory(invalid);
  expect(redacted).toEqual(failure([]));
  assertFrozen(redacted);
  expect(JSON.stringify(redacted)).not.toContain("private");
  expect(parseConfigSideband({ ...config(), definition: { pluginId: "private/invalid", definitionVersion: "" } })).toEqual(failure(["definition", "pluginId"]));
  const nested = { ...extension, dependencies: [{ kind: "plugin", definition: { pluginId: "private/invalid", definitionVersion: "" }, required: false }] };
  expect(parseResolvedPlan({ ...plan(true), definitions: [{ ...definition(true), extensions: [nested, nested] }] })).toEqual(
    failure(["definitions", 0, "extensions", 0, "dependencies", 0, "definition", "pluginId"]),
  );
});

test("coherence goldens cover duplicate, mismatch and orphan links without revealing identifiers", () => {
  const base = plan(true);
  const [installed] = base.inventory.installations;
  if (!installed) throw new Error("expected installation");
  const withInstall = (entries: readonly unknown[]) => ({ ...base, inventory: { ...base.inventory, installations: entries } });
  const orphan = { pluginId: "private-orphan", definitionVersion: "1" };
  expect(parseResolvedPlan(withInstall([installed, installed]))).toEqual(failure(["inventory", "installations"], "coherence"));
  expect(parseResolvedPlan(withInstall([{ ...installed, selectedExtensions: ["validation", "validation"] }]))).toEqual(
    failure(["inventory", "installations", 0], "coherence"),
  );
  expect(parseResolvedPlan(withInstall([{ ...installed, operatorBindings: [binding, binding] }]))).toEqual(
    failure(["inventory", "installations", 0], "coherence"),
  );
  expect(parseResolvedPlan(withInstall([{ ...installed, operatorBindings: [] }]))).toEqual(
    failure(["inventory", "installations", 0, "operatorBindings"], "coherence"),
  );
  expect(parseResolvedPlan(withInstall([{ ...installed, operatorBindings: [{ ...binding, artifactKey: "wrong" }] }]))).toEqual(
    failure(["inventory", "installations", 0, "selectedExtensions"], "coherence"),
  );
  expect(parseResolvedPlan({ ...base, configs: [config(), config()] })).toEqual(failure(["inventory", "installations", 0], "coherence"));
  expect(parseResolvedPlan({ ...base, configs: [{ ...config(), definition: orphan }] })).toEqual(failure(["configs", 0, "definition"], "coherence"));
  expect(parseResolvedPlan({ ...base, configs: [config("wrong")] })).toEqual(failure(["configs", 0], "coherence"));
  expect(parseResolvedPlan({ ...base, provenance: { ...base.provenance, revision: "wrong" } })).toEqual(failure(["provenance", "revision"], "coherence"));
  expect(parseResolvedPlan({ ...base, definitions: [...base.definitions, { ...definition(), identity: { ...orphan, name: "Orphan" } }] })).toEqual(
    failure(["definitions"], "coherence"),
  );
  expect(parseResolvedPlan({ ...base, definitions: [definition(true), definition(true)] })).toEqual(failure(["definitions"], "coherence"));
});

function nest(depth: number): unknown {
  let value: unknown = null;
  for (let index = 0; index < depth; index++) value = [value];
  return value;
}

test("snapshot limits include all nodes, keys, strings and root-relative depth", () => {
  const base = config();
  // Seven visits including the root and `values`, before visiting any array items.
  const minimal = { schemaVersion: 2, revision: "c", definition: { pluginId: "d", definitionVersion: "e" } };
  const consumed = Object.keys(minimal).join("").length + "valuespluginIddefinitionVersioncde".length;
  for (const values of [nest(63), Array(9_993).fill(null), { "": "x".repeat(1_000_000 - consumed) }]) {
    expect(parseConfigSideband({ ...minimal, values }).success).toBe(true);
  }
  for (const values of [nest(64), Array(9_994).fill(null), { x: "x".repeat(1_000_000 - consumed) }]) {
    expect(parseConfigSideband({ ...minimal, values })).toEqual(invalidJson);
  }
  const extra = "x".repeat(1_000_001);
  expect(parseInstallationInventory({ ...inventory(), extra })).toEqual(invalidJson);
  const result = parseResolvedPlan({ ...plan(), configs: [{ ...base, values: extra }] });
  expect(result).toEqual(invalidJson);
  assertFrozen(result);
});

test("wire accepts plan/inventory v3, config v2 and definition v1, but not mixed versions", () => {
  const base = plan();
  expect(parseResolvedPlan(base).success).toBe(true);
  expect(parseInstallationInventory(base.inventory).success).toBe(true);
  expect(parseConfigSideband(config()).success).toBe(true);
  for (const schemaVersion of [1, 2, 4, "3", undefined]) {
    const inventory = { ...base.inventory, schemaVersion };
    const standalone = schemaVersion === undefined ? invalidJson : failure(["schemaVersion"]);
    expect(parseResolvedPlan({ ...base, schemaVersion })).toEqual(standalone);
    expect(parseInstallationInventory(inventory)).toEqual(standalone);
    expect(parseResolvedPlan({ ...base, inventory })).toEqual(schemaVersion === undefined ? invalidJson : failure(["inventory", "schemaVersion"]));
  }
  for (const schemaVersion of [1, 3]) {
    const sideband = { ...config(), schemaVersion };
    expect(parseConfigSideband(sideband)).toEqual(failure(["schemaVersion"]));
    expect(parseResolvedPlan({ ...base, configs: [sideband] })).toEqual(failure(["configs", 0, "schemaVersion"]));
  }
  for (const schemaVersion of [2, 3]) {
    expect(parseResolvedPlan({ ...base, definitions: [{ ...definition(), schemaVersion }] })).toEqual(failure(["definitions", 0, "schemaVersion"]));
  }
});

test("legacy v2 snapshots are rejected, not projected onto v3", () => {
  const base = plan();
  const legacy = { ...base.inventory, schemaVersion: 2, validity: { freshUntil: 1000, authorizedUntil: 2000 } };
  expect(parseInstallationInventory(legacy).success).toBe(false);
  expect(parseResolvedPlan({ ...base, schemaVersion: 2, inventory: legacy }).success).toBe(false);
  expect(parseResolvedPlan({ ...base, inventory: legacy }).success).toBe(false);
});

test("checked envelopes reject former deadlines, routing fields and trust assertions", () => {
  const base = plan();
  const legacyFields = [{ validity: { freshUntil: 1000, authorizedUntil: 2000 } }, { freshUntil: 1000 }, { authorizedUntil: 2000 }];
  const extras = [...legacyFields, ...["scope", "hostId", "tenantId"].map((field) => ({ [field]: "private-route" })), { trusted: true }];
  for (const extra of extras) {
    expect(parseResolvedPlan({ ...base, ...extra })).toEqual(failure([]));
    expect(parseInstallationInventory({ ...base.inventory, ...extra })).toEqual(failure([]));
    expect(parseResolvedPlan({ ...base, inventory: { ...base.inventory, ...extra } })).toEqual(failure(["inventory"]));
    expect(parseConfigSideband({ ...config(), ...extra })).toEqual(failure([]));
    expect(parseResolvedPlan({ ...base, provenance: { ...base.provenance, ...extra } })).toEqual(failure(["provenance"]));
  }
});
