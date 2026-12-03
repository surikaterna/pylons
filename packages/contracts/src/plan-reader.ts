import { type DeclarationPath, list, own, record, reject, text } from "./declaration-input.js";
import { isIdentifier, readDefinition, readSchemaVersion } from "./declaration-reader.js";
import type { DefinitionRef, PluginDefinition } from "./definition.js";
import type { Installation, Scope } from "./installation.js";
import { readConfig, readInventory, readRevision } from "./installation-reader.js";
import type { JsonValue } from "./json.js";
import type { ResolvedPlan } from "./plan.js";

function key(ref: DefinitionRef): string {
  return JSON.stringify([ref.pluginId, ref.definitionVersion]);
}

function sameScope(left: Scope, right: Scope): boolean {
  return left.hostId === right.hostId && left.tenantId === right.tenantId;
}

function checkSelections(installation: Installation, definition: PluginDefinition, path: DeclarationPath): void {
  const { selectedExtensions, operatorBindings } = installation;
  if (operatorBindings.length !== selectedExtensions.length) reject([...path, "operatorBindings"], "coherence");
  const artifacts = new Map(definition.extensions.map((entry) => [entry.id, entry.artifactKey]));
  const bindings = new Map(operatorBindings.map((entry) => [entry.extensionId, entry.artifactKey]));
  for (const id of selectedExtensions) {
    const artifact = artifacts.get(id);
    if (artifact === undefined || bindings.get(id) !== artifact) reject([...path, "selectedExtensions"], "coherence");
  }
}

function checkReferences(plan: ResolvedPlan, path: DeclarationPath): void {
  const { inventory, definitions, configs } = plan;
  const references = new Set(inventory.installations.map((entry) => key(entry.definition)));
  const byDefinition = new Map(definitions.map((entry) => [key(entry.identity), entry]));
  if (byDefinition.size !== definitions.length) reject([...path, "definitions"], "coherence");
  for (const ref of byDefinition.keys()) {
    if (!references.has(ref)) reject([...path, "definitions"], "coherence");
  }
  const configCounts = new Map<string, number>();
  configs.forEach((config, index) => {
    const configPath: DeclarationPath = [...path, "configs", index];
    if (!sameScope(config.scope, inventory.scope) || config.revision !== inventory.revision) reject(configPath, "coherence");
    const ref = key(config.definition);
    if (!references.has(ref)) reject([...configPath, "definition"], "coherence");
    configCounts.set(ref, (configCounts.get(ref) ?? 0) + 1);
  });
  inventory.installations.forEach((installation, index) => {
    const installationPath: DeclarationPath = [...path, "inventory", "installations", index];
    const ref = key(installation.definition);
    const definition = byDefinition.get(ref);
    if (!definition || configCounts.get(ref) !== 1) reject(installationPath, "coherence");
    checkSelections(installation, definition, installationPath);
  });
}

function readProvenance(value: JsonValue | undefined, path: DeclarationPath): ResolvedPlan["provenance"] {
  const input = record(value, path, ["sourceId", "revision", "authorizationId"]);
  return Object.freeze({
    sourceId: text(own(input, "sourceId"), [...path, "sourceId"], isIdentifier),
    revision: readRevision(own(input, "revision"), [...path, "revision"]),
    authorizationId: text(own(input, "authorizationId"), [...path, "authorizationId"], isIdentifier),
  });
}

export function readPlan(value: JsonValue, path: DeclarationPath): ResolvedPlan {
  const input = record(value, path, ["schemaVersion", "inventory", "definitions", "configs", "provenance"]);
  const plan = Object.freeze({
    schemaVersion: readSchemaVersion(input, path),
    inventory: readInventory(own(input, "inventory"), [...path, "inventory"]),
    definitions: list(own(input, "definitions"), [...path, "definitions"], readDefinition),
    configs: list(own(input, "configs"), [...path, "configs"], readConfig),
    provenance: readProvenance(own(input, "provenance"), [...path, "provenance"]),
  });
  if (plan.provenance.revision !== plan.inventory.revision) reject([...path, "provenance", "revision"], "coherence");
  checkReferences(plan, path);
  return plan;
}
