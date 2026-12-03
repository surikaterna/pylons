import { type DeclarationPath, list, own, record, reject, requiredJson, text } from "./declaration-input.js";
import { isIdentifier, isVersion, readDefinitionRef, readSchemaVersion } from "./declaration-reader.js";
import type { ArtifactBinding, ConfigSideband, Installation, InstallationInventory, Scope, Validity } from "./installation.js";
import type { JsonValue } from "./json.js";

function readScope(value: JsonValue | undefined, path: DeclarationPath): Scope {
  const input = record(value, path, ["hostId", "tenantId"]);
  return Object.freeze({
    hostId: text(own(input, "hostId"), [...path, "hostId"], isIdentifier),
    tenantId: text(own(input, "tenantId"), [...path, "tenantId"], isIdentifier),
  });
}

export function readRevision(value: JsonValue | undefined, path: DeclarationPath): string {
  return text(value, path, (revision) => revision.length > 0 && revision.length <= 256);
}

function finite(value: JsonValue | undefined, path: DeclarationPath): number {
  if (typeof value !== "number" || !Number.isFinite(value)) reject(path);
  return value;
}

function readValidity(value: JsonValue | undefined, path: DeclarationPath): Validity {
  const input = record(value, path, ["freshUntil", "authorizedUntil"]);
  return Object.freeze({
    freshUntil: finite(own(input, "freshUntil"), [...path, "freshUntil"]),
    authorizedUntil: finite(own(input, "authorizedUntil"), [...path, "authorizedUntil"]),
  });
}

function readIntegrity(value: JsonValue | undefined, path: DeclarationPath): ArtifactBinding["integrity"] {
  const input = record(value, path, ["algorithm", "digest"]);
  const algorithm = own(input, "algorithm");
  if (algorithm !== "sha256") reject([...path, "algorithm"]);
  return Object.freeze({ algorithm, digest: text(own(input, "digest"), [...path, "digest"], (digest) => /^[a-f0-9]{64}$/.test(digest)) });
}

function readBinding(value: JsonValue, path: DeclarationPath): ArtifactBinding {
  const input = record(value, path, ["extensionId", "artifactKey", "artifactVersion", "locator", "integrity", "loaderId"]);
  return Object.freeze({
    extensionId: text(own(input, "extensionId"), [...path, "extensionId"], isIdentifier),
    artifactKey: text(own(input, "artifactKey"), [...path, "artifactKey"], isIdentifier),
    artifactVersion: text(own(input, "artifactVersion"), [...path, "artifactVersion"], isVersion),
    locator: text(own(input, "locator"), [...path, "locator"], (locator) => locator.length > 0 && locator.length <= 2048),
    integrity: readIntegrity(own(input, "integrity"), [...path, "integrity"]),
    loaderId: text(own(input, "loaderId"), [...path, "loaderId"], isIdentifier),
  });
}

function readInstallation(value: JsonValue, path: DeclarationPath): Installation {
  const input = record(value, path, ["definition", "enabled", "selectedExtensions", "operatorBindings"]);
  const definition = readDefinitionRef(own(input, "definition"), [...path, "definition"]);
  const enabled = own(input, "enabled");
  if (typeof enabled !== "boolean") reject([...path, "enabled"]);
  return Object.freeze({
    definition,
    enabled,
    selectedExtensions: list(own(input, "selectedExtensions"), [...path, "selectedExtensions"], (item, path) => text(item, path, isIdentifier)),
    operatorBindings: list(own(input, "operatorBindings"), [...path, "operatorBindings"], readBinding),
  });
}

function checkInstallationIds(installations: readonly Installation[], path: DeclarationPath): void {
  if (new Set(installations.map((entry) => entry.definition.pluginId)).size !== installations.length) reject(path, "coherence");
  installations.forEach((entry, index) => {
    const selections = entry.selectedExtensions;
    const bindings = entry.operatorBindings.map((binding) => binding.extensionId);
    if (new Set(selections).size !== selections.length || new Set(bindings).size !== bindings.length) reject([...path, index], "coherence");
  });
}

export function readInventory(value: JsonValue | undefined, path: DeclarationPath): InstallationInventory {
  const input = record(value, path, ["schemaVersion", "scope", "revision", "validity", "installations"]);
  const schemaVersion = readSchemaVersion(input, path);
  const scope = readScope(own(input, "scope"), [...path, "scope"]);
  const revision = readRevision(own(input, "revision"), [...path, "revision"]);
  const validity = readValidity(own(input, "validity"), [...path, "validity"]);
  const installations = list(own(input, "installations"), [...path, "installations"], readInstallation);
  checkInstallationIds(installations, [...path, "installations"]);
  return Object.freeze({ schemaVersion, scope, revision, validity, installations });
}

export function readConfig(value: JsonValue, path: DeclarationPath): ConfigSideband {
  const input = record(value, path, ["schemaVersion", "scope", "revision", "definition", "values"]);
  return Object.freeze({
    schemaVersion: readSchemaVersion(input, path),
    scope: readScope(own(input, "scope"), [...path, "scope"]),
    revision: readRevision(own(input, "revision"), [...path, "revision"]),
    definition: readDefinitionRef(own(input, "definition"), [...path, "definition"]),
    values: requiredJson(own(input, "values"), [...path, "values"]),
  });
}
