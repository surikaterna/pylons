import type { Capability, DiagnosticSink, PluginDefinition } from "@pylons/contracts";
import type { ArtifactMapping, LoaderOptions } from "@pylons/loader-mf/browser";
import { fields, text } from "./catalog-fields.js";
import { sameCapability } from "./title-contract.js";

export const limits = {
  timeoutMilliseconds: 3000,
  maximumBytes: 16_384,
  maximumMappings: 4,
  maximumMetadataCharacters: 16_384,
  maximumReservations: 4,
};
export const browserTarget = { host: "browser", hostContractVersion: "1" } as const;
export const identifier = /^[A-Za-z0-9_-]{1,128}$/;
export const sha256 = /^[a-f0-9]{64}$/;
const route = /^\/artifacts\/[A-Za-z0-9_-]{1,128}\.js$/;

function assertTarget(definition: PluginDefinition, extensionId: string, artifactKey: string, capability: Capability) {
  const extension = definition.extensions.find(({ id }) => id === extensionId);
  if (
    !extension ||
    extension.artifactKey !== artifactKey ||
    !extension.hosts.includes(browserTarget.host) ||
    extension.hostContractVersion !== browserTarget.hostContractVersion ||
    extension.activation.kind !== "demand-capability" ||
    !sameCapability(extension.activation.capability, capability) ||
    extension.provides.filter((provided) => sameCapability(provided, capability)).length !== 1
  ) {
    throw new Error(`MF release does not match the declared browser extension: ${definition.identity.pluginId}/${extensionId}`);
  }
}

export function mapRelease(origin: string, definition: PluginDefinition, entry: unknown, publishers: readonly string[]): ArtifactMapping {
  const release = fields(entry, [
    "host",
    "hostContractVersion",
    "extensionId",
    "artifactKey",
    "artifactVersion",
    "capability",
    "artifactPath",
    "digest",
    "publisherId",
    "container",
    "expose",
    "exportName",
  ]);
  if (release.host !== browserTarget.host || release.hostContractVersion !== browserTarget.hostContractVersion) throw new Error("Unapproved MF target");
  const { capabilityId, contractVersion } = fields(release.capability, ["capabilityId", "contractVersion"]);
  const extensionId = text(release.extensionId, "extensionId");
  const artifactKey = text(release.artifactKey, "artifactKey");
  assertTarget(definition, extensionId, artifactKey, {
    capabilityId: text(capabilityId, "capabilityId"),
    contractVersion: text(contractVersion, "contractVersion"),
  });
  const publisherId = text(release.publisherId, "publisherId", identifier);
  if (!publishers.includes(publisherId)) throw new Error("Unapproved MF publisher");
  const locator = new URL(text(release.artifactPath, "artifactPath", route), origin).href;
  return {
    definition,
    binding: {
      extensionId,
      artifactKey,
      artifactVersion: text(release.artifactVersion, "artifactVersion"),
      locator,
      loaderId: "mf-single-script",
      integrity: { algorithm: "sha256", digest: text(release.digest, "digest", sha256) },
    },
    host: browserTarget.host,
    publisherId,
    container: text(release.container, "container", identifier),
    expose: text(release.expose, "expose", /^\.\/[A-Za-z0-9_-]{1,128}$/),
    exportName: text(release.exportName, "exportName", identifier),
    profile: "single-script",
    executableFiles: [locator],
  };
}

export function localLoaderOptions(
  origin: string,
  mappings: readonly ArtifactMapping[],
  publishers: readonly string[],
  diagnostics: DiagnosticSink,
): LoaderOptions {
  return {
    operatorId: "local_operator",
    trustedOperatorIds: ["local_operator"],
    trustedPublisherIds: publishers,
    trustedOrigins: [origin],
    mappings,
    limits,
    diagnostics,
  };
}
