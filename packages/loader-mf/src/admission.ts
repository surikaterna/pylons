import { type DiagnosticSink, parseArtifactBinding, parsePluginDefinition } from "@pylons/contracts";
import { allowlist, fields, identifier, limits, list, origin, reject } from "./admission-input.js";
import { selector } from "./selector.js";
import type { ArtifactMapping, LoadPolicy } from "./types.js";

interface Admission extends LoadPolicy {
  readonly match: (key: string) => ArtifactMapping | undefined;
}

function admitMapping(input: unknown, publishers: readonly string[], origins: readonly string[]) {
  const read = fields(input, ["definition", "binding", "host", "publisherId", "container", "expose", "exportName", "profile", "executableFiles"]);
  const publisherId = read("publisherId");
  const container = read("container");
  const expose = read("expose");
  const exportName = read("exportName");
  const profile = read("profile");
  if (!identifier(publisherId) || !publishers.includes(publisherId) || !identifier(container) || !identifier(exportName)) reject();
  if (typeof expose !== "string" || !/^\.\/[A-Za-z0-9_-]{1,128}$/.test(expose) || profile !== "single-script") reject();
  const binding = parseArtifactBinding(read("binding"));
  const definition = parsePluginDefinition(read("definition"));
  if (!binding.success || !definition.success) reject();
  const { locator, extensionId, artifactKey } = binding.data;
  const url = new URL(locator);
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.hash || !origins.includes(url.origin)) reject();
  const files = list(read("executableFiles"), 1);
  if (files.length !== 1 || files[0] !== locator) reject();
  const extension = definition.data.extensions.find((entry) => entry.id === extensionId && entry.artifactKey === artifactKey);
  const requestedHost = read("host");
  const host = extension?.hosts.find((host) => host === requestedHost);
  if (!extension || !host) reject();
  const mapping = Object.freeze({
    definition: definition.data,
    binding: binding.data,
    host,
    publisherId,
    container,
    expose,
    exportName,
    profile,
    executableFiles: Object.freeze([locator]),
  });
  return { mapping, extension };
}

function diagnosticSink(value: unknown): value is DiagnosticSink {
  return typeof value === "object" && value !== null && "write" in value && typeof value.write === "function";
}

export function admit(input: unknown): Admission | undefined {
  try {
    const read = fields(input, ["operatorId", "trustedOperatorIds", "trustedPublisherIds", "trustedOrigins", "mappings", "limits", "diagnostics"]);
    const policy = limits(read("limits"));
    const operatorId = read("operatorId");
    const trustedOperatorIds = allowlist(read("trustedOperatorIds"), identifier);
    if (!identifier(operatorId) || !trustedOperatorIds.includes(operatorId)) reject();
    const diagnostics = read("diagnostics");
    if (!diagnosticSink(diagnostics)) reject();
    const trustedPublisherIds = allowlist(read("trustedPublisherIds"), identifier);
    const trustedOrigins = allowlist(read("trustedOrigins"), origin);
    const entries = list(read("mappings"), policy.maximumMappings).map((row) => admitMapping(row, trustedPublisherIds, trustedOrigins));
    const metadata = { operatorId, trustedOperatorIds, trustedPublisherIds, trustedOrigins, limits: policy, mappings: entries.map((entry) => entry.mapping) };
    if (JSON.stringify(metadata).length > policy.maximumMetadataCharacters) reject();
    const index = new Map<string, ArtifactMapping | undefined>();
    // An ambiguous selector remains denied even if a third row repeats it.
    for (const { mapping, extension } of entries) {
      const key = selector(mapping.host, mapping.definition, extension, mapping.binding);
      index.set(key, index.has(key) ? undefined : mapping);
    }
    return Object.freeze({ limits: policy, diagnostics, match: (key: string) => index.get(key) });
  } catch {
    return undefined;
  }
}
