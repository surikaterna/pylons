import {
  type DeclarationPath,
  own,
  parseDeclaration,
  readBoolean,
  readField,
  readList,
  readText,
  readWireVersion,
  record,
  reject,
  requiredJson,
  text,
} from "./declaration-input.js";
import { isIdentifier, isVersion, readDefinitionRef } from "./declaration-reader.js";
import type { ArtifactBinding, ConfigSideband, Installation, InstallationInventory } from "./installation.js";
import type { JsonValue } from "./json.js";
import type { ParseFailure, Result } from "./parsing.js";

export function readRevision(value: JsonValue | undefined, path: DeclarationPath): string {
  return text(value, path, (revision) => revision.length > 0 && revision.length <= 256);
}

function readIntegrity(value: JsonValue | undefined, path: DeclarationPath): ArtifactBinding["integrity"] {
  const input = record(value, path, ["algorithm", "digest"]);
  const algorithm = own(input, "algorithm");
  if (algorithm !== "sha256") reject([...path, "algorithm"]);
  return Object.freeze({ algorithm, digest: readText(input, path, "digest", (digest) => /^[a-f0-9]{64}$/.test(digest)) });
}

function readBinding(value: JsonValue, path: DeclarationPath): ArtifactBinding {
  const input = record(value, path, ["extensionId", "artifactKey", "artifactVersion", "locator", "integrity", "loaderId"]);
  return Object.freeze({
    extensionId: readText(input, path, "extensionId", isIdentifier),
    artifactKey: readText(input, path, "artifactKey", isIdentifier),
    artifactVersion: readText(input, path, "artifactVersion", isVersion),
    locator: readText(input, path, "locator", (locator) => locator.length > 0 && locator.length <= 2048),
    integrity: readField(input, path, "integrity", readIntegrity),
    loaderId: readText(input, path, "loaderId", isIdentifier),
  });
}

export function parseArtifactBinding(input: unknown): Result<ArtifactBinding, ParseFailure> {
  return parseDeclaration(input, readBinding);
}

function readInstallation(value: JsonValue, path: DeclarationPath): Installation {
  const input = record(value, path, ["definition", "enabled", "selectedExtensions", "operatorBindings"]);
  return Object.freeze({
    definition: readField(input, path, "definition", readDefinitionRef),
    enabled: readBoolean(input, path, "enabled"),
    selectedExtensions: readList(input, path, "selectedExtensions", (item, path) => text(item, path, isIdentifier)),
    operatorBindings: readList(input, path, "operatorBindings", readBinding),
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
  const input = record(value, path, ["schemaVersion", "revision", "installations"]);
  const schemaVersion = readWireVersion(input, path, 3);
  const revision = readField(input, path, "revision", readRevision);
  const installations = readList(input, path, "installations", readInstallation);
  checkInstallationIds(installations, [...path, "installations"]);
  return Object.freeze({ schemaVersion, revision, installations });
}

export function readConfig(value: JsonValue, path: DeclarationPath): ConfigSideband {
  const input = record(value, path, ["schemaVersion", "revision", "definition", "values"]);
  return Object.freeze({
    schemaVersion: readWireVersion(input, path, 2),
    revision: readField(input, path, "revision", readRevision),
    definition: readField(input, path, "definition", readDefinitionRef),
    values: readField(input, path, "values", requiredJson),
  });
}
