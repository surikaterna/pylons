import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { type ArtifactBinding, parsePluginDefinition, parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import { extract } from "../authoring/extract/index.ts";
import schema from "./customer.schema.json";
import { type CustomerConfig, customerValidator } from "./validate.ts";

const source = extract();
const parsed = parsePluginDefinition({ ...source.definition, configurationSchema: schema });
const records = source.bindings.find((item) => item.extensionId === "records");
if (!parsed.success || records?.artifactKey !== "customers.records" || records.handler.exportName !== "records") throw Error("Missing records definition");
export const definition = parsed.data;
export const capability = records.capability;
export const context = { authorizationId: "customer-trial" };
export const validate = customerValidator(definition.configurationSchema);

const binding: ArtifactBinding = Object.freeze({
  extensionId: "records",
  artifactKey: "customers.records",
  artifactVersion: "local-1",
  loaderId: "local",
  locator: "memory:customers.records",
  integrity: Object.freeze({ algorithm: "sha256", digest: "5c4417d345d9ffb5153df34b56c02afdf1ced4c86c53782b850290099bd5382c" }),
});

export function approved(candidate: ArtifactBinding | undefined) {
  return isDeepStrictEqual(candidate, binding);
}

export function frame(values: CustomerConfig) {
  const revision = randomUUID();
  const { pluginId, definitionVersion } = definition.identity;
  const ref = { pluginId, definitionVersion };
  const installation = { definition: ref, enabled: true, selectedExtensions: ["records"], operatorBindings: [binding] };
  return {
    schemaVersion: 3,
    inventory: { schemaVersion: 3, revision, installations: [installation] },
    definitions: [definition],
    configs: [{ schemaVersion: 2, revision, definition: ref, values }],
    provenance: { sourceId: "local", revision, ...context },
  } satisfies ResolvedPlan;
}

export function admit(input: unknown) {
  const parsed = parseResolvedPlan(input);
  if (!parsed.success) throw Error("Invalid Customer plan");
  const { definitions, inventory, configs } = parsed.data;
  const install = inventory.installations[0];
  if (definitions.length !== 1 || !isDeepStrictEqual(definitions[0], definition) || !install?.enabled || !approved(install.operatorBindings[0])) {
    throw Error("Unapproved Customer plan");
  }
  if (install.operatorBindings.length !== 1) throw Error("Unapproved Customer plan");
  validate.effective(configs[0]?.values);
  return parsed.data;
}
