import {
  type DeclarationField,
  type DeclarationPath,
  type JsonRecord,
  list,
  own,
  parseDeclaration,
  readBoolean,
  readField,
  readList,
  readText,
  record,
  reject,
  requiredJson,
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
    pluginId: readText(identity, path, "pluginId", isPluginId),
    name: readText(identity, path, "name", isDisplayName),
    definitionVersion: readText(identity, path, "definitionVersion", isVersion),
  });
}

export function readDefinitionRef(value: JsonValue | undefined, path: DeclarationPath): DefinitionRef {
  const ref = record(value, path, ["pluginId", "definitionVersion"]);
  return Object.freeze({
    pluginId: readText(ref, path, "pluginId", isPluginId),
    definitionVersion: readText(ref, path, "definitionVersion", isVersion),
  });
}

export function readCapability(value: JsonValue | undefined, path: DeclarationPath): Capability {
  const capability = record(value, path, ["capabilityId", "contractVersion"]);
  return Object.freeze({
    capabilityId: readText(capability, path, "capabilityId", isIdentifier),
    contractVersion: readText(capability, path, "contractVersion", isVersion),
  });
}

export function readDependency(value: JsonValue, path: DeclarationPath): Dependency {
  const input = record(value, path);
  const kind = own(input, "kind");
  if (kind === "plugin") {
    record(input, path, ["kind", "definition", "required"]);
    return Object.freeze({ kind, definition: readField(input, path, "definition", readDefinitionRef), required: readBoolean(input, path, "required") });
  }
  if (kind === "capability") {
    record(input, path, ["kind", "capability", "required"]);
    return Object.freeze({ kind, capability: readField(input, path, "capability", readCapability), required: readBoolean(input, path, "required") });
  }
  return reject([...path, "kind"]);
}

function readContribution(value: JsonValue, path: DeclarationPath): Contribution {
  const input = record(value, path, ["id", "kind", "required", "metadata", "provider"]);
  const id = readText(input, path, "id", isIdentifier);
  const kind = readText(input, path, "kind", isContributionKind);
  const required = readBoolean(input, path, "required");
  const metadata = readField(input, path, "metadata", requiredJson);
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
    return Object.freeze({ kind, capability: readField(input, path, "capability", readCapability) });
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
    id: readText(input, path, "id", isIdentifier),
    artifactKey: readText(input, path, "artifactKey", isIdentifier),
    hosts: readField(input, path, "hosts", readHosts),
    hostContractVersion: readText(input, path, "hostContractVersion", isVersion),
    provides: readList(input, path, "provides", readCapability),
    activation: readField(input, path, "activation", readActivation),
    dependencies: readList(input, path, "dependencies", readDependency),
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
  const contributions = readList(input, path, "contributions", readContribution);
  const extensions = readList(input, path, "extensions", readExtension);
  const dependencies = readList(input, path, "dependencies", readDependency);
  const configurationSchema = own(input, "configurationSchema");
  requireUniqueIds(contributions, [...path, "contributions"]);
  requireUniqueIds(extensions, [...path, "extensions"]);
  if (configurationSchema === undefined) return { contributions, extensions, dependencies };
  return { contributions, extensions, dependencies, configurationSchema };
}

export function readDefinition(value: JsonValue, path: DeclarationPath): PluginDefinition {
  const input = record(value, path, [...declarationKeys, "identity"]);
  const schemaVersion = readSchemaVersion(input, path);
  const identity = readField(input, path, "identity", readIdentity);
  return Object.freeze({ schemaVersion, identity, ...readDeclarations(input, path) });
}

export function parsePluginDefinition(input: unknown): Result<PluginDefinition, ParseFailure> {
  return parseDeclaration(input, readDefinition);
}
