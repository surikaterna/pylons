import { type ArtifactBinding, type DefinitionRef, type PluginDefinition, parsePluginPackage } from "@pylons/contracts";
import type { ArtifactMapping } from "@pylons/loader-mf/browser";
import { fields, rows, text, unique } from "./catalog-fields.js";
import { identifier, limits, localLoaderOptions, mapRelease, sha256 } from "./mf-release.js";
import { sameDefinition } from "./title-contract.js";

export interface Approval {
  readonly definition: DefinitionRef;
  readonly bindings: readonly ArtifactBinding[];
}

export const catalogPath = "/catalog.json";

export async function catalogDigest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function definitionDigest(definition: PluginDefinition): Promise<string> {
  return catalogDigest(definition);
}

function checkBrowserOwnership(pluginId: string, bindings: readonly ArtifactBinding[]) {
  // Each approval pins one plugin definition and only maps browser releases.
  const versions = new Set(bindings.map(({ artifactVersion }) => artifactVersion));
  if (versions.size > 1) throw new Error(`Conflicting MF artifact versions for ${pluginId}: ${[...versions].sort().join(", ")}`);
  const keys = bindings.map(({ artifactKey }) => artifactKey).sort();
  const duplicate = keys.find((key, index) => key === keys[index + 1]);
  if (duplicate !== undefined) throw new Error(`Duplicate MF artifact key for ${pluginId}: ${duplicate}`);
}

async function bindApproval(origin: string, entry: unknown, definitions: readonly PluginDefinition[], publishers: readonly string[]) {
  const { definition: ref, definitionSha256, releases } = fields(entry, ["definition", "definitionSha256", "releases"]);
  const { pluginId, definitionVersion } = fields(ref, ["pluginId", "definitionVersion"]);
  const definition = { pluginId: text(pluginId, "pluginId", /^.{1,256}$/), definitionVersion: text(definitionVersion, "definitionVersion") };
  const installed = definitions.find(({ identity }) => sameDefinition(identity, definition));
  if (!installed || (await definitionDigest(installed)) !== text(definitionSha256, "definitionSha256", sha256)) {
    throw new Error(`Operator approval does not match an exact installed definition: ${definition.pluginId}@${definition.definitionVersion}`);
  }
  const mappings = rows(releases, "releases", limits.maximumMappings).map((release) => mapRelease(origin, installed, release, publishers));
  const bindings = mappings.map(({ binding }) => binding);
  unique(
    bindings.map(({ extensionId }) => extensionId),
    "approved extension",
  );
  checkBrowserOwnership(definition.pluginId, bindings);
  const approval: Approval = { definition, bindings };
  return { approval, mappings };
}

function checkMappings(origin: string, mappings: readonly ArtifactMapping[], publishers: readonly string[]) {
  unique(
    mappings.map(({ binding }) => binding.locator),
    "approved artifact path",
  );
  unique(
    mappings.map(({ container }) => container),
    "approved MF container",
  );
  const options = localLoaderOptions(origin, mappings, publishers, { write() {} });
  if (mappings.length > limits.maximumMappings || JSON.stringify(options).length > limits.maximumMetadataCharacters) {
    throw new Error("MF catalog exceeds loader limits");
  }
}

export async function composeCatalog(origin: string, document: unknown) {
  const payload = fields(document, ["packages", "operator"]);
  const packages = rows(payload.packages, "packages");
  const definitions = packages.map((raw, index) => {
    const parsed = parsePluginPackage(raw);
    if (!parsed.success) throw new Error(`Invalid installed declaration at entry ${index + 1}: ${parsed.error.code}`);
    return parsed.data;
  });
  unique(
    definitions.map(({ identity }) => identity.pluginId),
    "installed plugin",
  );
  const operator = fields(payload.operator, ["schemaVersion", "trustedPublisherIds", "approvals"]);
  if (operator.schemaVersion !== 1) throw new Error("Unsupported operator catalog version");
  const publishers = rows(operator.trustedPublisherIds, "trustedPublisherIds").map((id) => text(id, "publisherId", identifier));
  unique(publishers, "trusted publisher");
  const entries = await Promise.all(rows(operator.approvals, "approvals").map((entry) => bindApproval(origin, entry, definitions, publishers)));
  const approvals = entries.map(({ approval }) => approval);
  unique(
    approvals.map(({ definition }) => definition.pluginId),
    "operator approval",
  );
  const mappings = entries.flatMap((entry) => entry.mappings);
  checkMappings(origin, mappings, publishers);
  return { packages, definitions, approvals, mappings, publishers };
}
