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

test("v2 plans normalize envelope order, keep array order and preserve deeply frozen arbitrary JSON", () => {
  const { inventory: installs, provenance } = plan(true);
  const shared = { ["__proto__"]: { untouched: true }, constructor: "plain", "private-key": [null, 1, false] };
  const sideband = { ...config(), values: [shared, null, shared] };
  const metadata = { ...definition(true), configurationSchema: shared };
  const result = parseResolvedPlan({ provenance, configs: [sideband], definitions: [metadata], inventory: installs, schemaVersion: 2 });
  if (!result.success) throw new Error("plan rejected");
  expect(Object.keys(result.data)).toEqual(["schemaVersion", "inventory", "definitions", "configs", "provenance"]);
  expect(Object.keys(result.data.configs[0] ?? {})).toEqual(["schemaVersion", "revision", "definition", "values"]);
  expect(JSON.stringify(result.data)).toBe(JSON.stringify({ schemaVersion: 2, inventory: installs, definitions: [metadata], configs: [sideband], provenance }));
  assertFrozen(result);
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
  const invalid = { ...base, "private-key": "private-value", validity: {} };
  const redacted = parseInstallationInventory(invalid);
  expect(redacted).toEqual(failure([]));
  assertFrozen(redacted);
  expect(JSON.stringify(redacted)).not.toContain("private");
  expect(parseConfigSideband({ ...config(), definition: { pluginId: "private/invalid", definitionVersion: "" } })).toEqual(failure(["definition", "pluginId"]));
  const nested = { ...extension, dependencies: [{ kind: "plugin", definition: { pluginId: "private/invalid", definitionVersion: "" }, required: false }] };
  expect(parseResolvedPlan({ ...plan(true), definitions: [{ ...definition(true), extensions: [nested, nested] }] })).toEqual(
    failure(["definitions", 0, "extensions", 0, "dependencies", 0, "definition", "pluginId"]),
  );
  expect(parseInstallationInventory({ ...base, validity: { freshUntil: "private", authorizedUntil: null } })).toEqual(failure(["validity", "freshUntil"]));
  expect(parseInstallationInventory({ ...base, validity: { freshUntil: 0 } })).toEqual(failure(["validity", "authorizedUntil"]));
  expect(parseInstallationInventory({ ...base, validity: { freshUntil: 0, authorizedUntil: Infinity } })).toEqual(invalidJson);
  expect(parseInstallationInventory({ ...base, validity: { freshUntil: 0.5, authorizedUntil: -1 } }).success).toBe(true);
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

test("wire rejects v1 and mixed v2 versions, and never accepts routing fields", () => {
  const base = plan();
  const v1Inventory = { ...base.inventory, schemaVersion: 1 };
  const v1Config = { ...config(), schemaVersion: 1 };
  expect(parseInstallationInventory(v1Inventory)).toEqual(failure(["schemaVersion"]));
  expect(parseConfigSideband(v1Config)).toEqual(failure(["schemaVersion"]));
  expect(parseResolvedPlan({ ...base, schemaVersion: 1 })).toEqual(failure(["schemaVersion"]));
  expect(parseResolvedPlan({ ...base, inventory: v1Inventory })).toEqual(failure(["inventory", "schemaVersion"]));
  expect(parseResolvedPlan({ ...base, configs: [v1Config] })).toEqual(failure(["configs", 0, "schemaVersion"]));
  for (const field of ["scope", "hostId", "tenantId"]) {
    const extra = { [field]: "private-route" };
    expect(parseResolvedPlan({ ...base, ...extra })).toEqual(failure([]));
    expect(parseInstallationInventory({ ...base.inventory, ...extra })).toEqual(failure([]));
    expect(parseConfigSideband({ ...config(), ...extra })).toEqual(failure([]));
  }
});
