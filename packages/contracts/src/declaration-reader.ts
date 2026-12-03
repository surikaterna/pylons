import {
  type DeclarationField,
  type DeclarationPath,
  type JsonRecord,
  list,
  own,
  parseDeclaration,
  record,
  reject,
  requiredJson,
  text,
} from "./declaration-input.js";
import type { Capability, Contribution, DefinitionRef, Dependency, Extension, Host, PluginDefinition } from "./definition.js";
import type { JsonValue } from "./json.js";
import { isScopedPackageName } from "./package-name.js";
import type { ParseFailure, Result } from "./parsing.js";

const identifierPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const contributionKindPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]*:[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
export const declarationKeys: readonly DeclarationField[] = ["schemaVersion", "contributions", "extensions", "dependencies", "configurationSchema"];

export function isIdentifier(value: string): boolean {
  return value.length <= 256 && identifierPattern.test(value);
}

function isPluginId(value: string): boolean {
  return isIdentifier(value) || isScopedPackageName(value);
}

export function isDisplayName(value: string): boolean {
  return value.length > 0 && value.length <= 256;
}

export function isVersion(value: string): boolean {
  return value.length > 0 && value.length <= 128;
}

function isContributionKind(value: string): boolean {
  return value.length <= 256 && contributionKindPattern.test(value);
}

function readIdentity(value: JsonValue | undefined, path: DeclarationPath): PluginDefinition["identity"] {
  const identity = record(value, path, ["pluginId", "name", "definitionVersion"]);
  return Object.freeze({
    pluginId: text(own(identity, "pluginId"), [...path, "pluginId"], isPluginId),
    name: text(own(identity, "name"), [...path, "name"], isDisplayName),
    definitionVersion: text(own(identity, "definitionVersion"), [...path, "definitionVersion"], isVersion),
  });
}

export function readDefinitionRef(value: JsonValue | undefined, path: DeclarationPath): DefinitionRef {
  const ref = record(value, path, ["pluginId", "definitionVersion"]);
  return Object.freeze({
    pluginId: text(own(ref, "pluginId"), [...path, "pluginId"], isPluginId),
    definitionVersion: text(own(ref, "definitionVersion"), [...path, "definitionVersion"], isVersion),
  });
}

export function readCapability(value: JsonValue | undefined, path: DeclarationPath): Capability {
  const capability = record(value, path, ["capabilityId", "contractVersion"]);
  return Object.freeze({
    capabilityId: text(own(capability, "capabilityId"), [...path, "capabilityId"], isIdentifier),
    contractVersion: text(own(capability, "contractVersion"), [...path, "contractVersion"], isVersion),
  });
}

function readRequired(input: JsonRecord, path: DeclarationPath): boolean {
  const required = own(input, "required");
  if (typeof required !== "boolean") reject([...path, "required"]);
  return required;
}

export function readDependency(value: JsonValue, path: DeclarationPath): Dependency {
  const input = record(value, path);
  const kind = own(input, "kind");
  if (kind === "plugin") {
    record(input, path, ["kind", "definition", "required"]);
    return Object.freeze({ kind, definition: readDefinitionRef(own(input, "definition"), [...path, "definition"]), required: readRequired(input, path) });
  }
  if (kind === "capability") {
    record(input, path, ["kind", "capability", "required"]);
    return Object.freeze({ kind, capability: readCapability(own(input, "capability"), [...path, "capability"]), required: readRequired(input, path) });
  }
  return reject([...path, "kind"]);
}

function readContribution(value: JsonValue, path: DeclarationPath): Contribution {
  const input = record(value, path, ["id", "kind", "required", "metadata", "provider"]);
  const id = text(own(input, "id"), [...path, "id"], isIdentifier);
  const kind = text(own(input, "kind"), [...path, "kind"], isContributionKind);
  const required = readRequired(input, path);
  const metadata = requiredJson(own(input, "metadata"), [...path, "metadata"]);
  const provider = own(input, "provider");
  if (provider === undefined) return Object.freeze({ id, kind, required, metadata });
  return Object.freeze({ id, kind, required, metadata, provider: readCapability(provider, [...path, "provider"]) });
}

function readActivation(value: JsonValue | undefined, path: DeclarationPath): Extension["activation"] {
  const input = record(value, path);
  const kind = own(input, "kind");
  if (kind === "startup") {
    record(input, path, ["kind"]);
    return Object.freeze({ kind });
  }
  if (kind === "demand-capability") {
    record(input, path, ["kind", "capability"]);
    return Object.freeze({ kind, capability: readCapability(own(input, "capability"), [...path, "capability"]) });
  }
  return reject([...path, "kind"]);
}

function readHost(value: JsonValue, path: DeclarationPath): Host {
  if (value === "server" || value === "browser" || value === "cli") return value;
  return reject(path);
}

function readHosts(value: JsonValue | undefined, path: DeclarationPath): readonly Host[] {
  const hosts = list(value, path, readHost);
  if (hosts.length === 0 || new Set(hosts).size !== hosts.length) reject(path);
  return hosts;
}

export function readExtension(value: JsonValue, path: DeclarationPath): Extension {
  const input = record(value, path, ["id", "artifactKey", "hosts", "hostContractVersion", "provides", "activation", "dependencies"]);
  return Object.freeze({
    id: text(own(input, "id"), [...path, "id"], isIdentifier),
    artifactKey: text(own(input, "artifactKey"), [...path, "artifactKey"], isIdentifier),
    hosts: readHosts(own(input, "hosts"), [...path, "hosts"]),
    hostContractVersion: text(own(input, "hostContractVersion"), [...path, "hostContractVersion"], isVersion),
    provides: list(own(input, "provides"), [...path, "provides"], readCapability),
    activation: readActivation(own(input, "activation"), [...path, "activation"]),
    dependencies: list(own(input, "dependencies"), [...path, "dependencies"], readDependency),
  });
}

export function readSchemaVersion(input: JsonRecord, path: DeclarationPath): 1 {
  const version = own(input, "schemaVersion");
  if (version !== 1) reject([...path, "schemaVersion"]);
  return version;
}

function requireUniqueIds(entries: readonly (Contribution | Extension)[], path: DeclarationPath): void {
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) reject(path, "coherence");
}

export function readDeclarations(input: JsonRecord, path: DeclarationPath): Omit<PluginDefinition, "schemaVersion" | "identity"> {
  const contributions = list(own(input, "contributions"), [...path, "contributions"], readContribution);
  const extensions = list(own(input, "extensions"), [...path, "extensions"], readExtension);
  const dependencies = list(own(input, "dependencies"), [...path, "dependencies"], readDependency);
  const configurationSchema = own(input, "configurationSchema");
  requireUniqueIds(contributions, [...path, "contributions"]);
  requireUniqueIds(extensions, [...path, "extensions"]);
  if (configurationSchema === undefined) return { contributions, extensions, dependencies };
  return { contributions, extensions, dependencies, configurationSchema };
}

export function readDefinition(value: JsonValue, path: DeclarationPath): PluginDefinition {
  const input = record(value, path, [...declarationKeys, "identity"]);
  const schemaVersion = readSchemaVersion(input, path);
  const identity = readIdentity(own(input, "identity"), [...path, "identity"]);
  return Object.freeze({ schemaVersion, identity, ...readDeclarations(input, path) });
}

export function parsePluginDefinition(input: unknown): Result<PluginDefinition, ParseFailure> {
  return parseDeclaration(input, readDefinition);
}
