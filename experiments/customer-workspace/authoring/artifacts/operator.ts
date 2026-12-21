import type { DiagnosticSink, PluginDefinition } from "@pylons/contracts";
import type { ArtifactMapping, LoaderOptions } from "../../../../packages/loader-mf/src/types.ts";

export const pins = {
  records: { bytes: 6684, digest: "9d95aefda8f3d97de677f745bea2273766871bff99ed2e1e3a7c4d9a10ac5670" },
  historyRecords: { bytes: 6722, digest: "94befba00830d96ade4625aaf76cc8705667783b4a262a2e841a3073d4ef9990" },
  warmup: { bytes: 6666, digest: "2c104066e1ce5d638bc6c84f3573cc11ab6497a4cd9c1cf8e315e09d7886cd21" },
  rename: { bytes: 6687, digest: "859092da47b29f3d78fe9650c5a886b9dea4b360e2b48bc36f61c9e967557e09" },
};

const publisherId = "customer_publisher";
const operatorId = "customer_operator";
export const maximumBytes = 16_384;

export function browserOptions(definition: PluginDefinition, port: number, diagnostics: DiagnosticSink): LoaderOptions {
  const { pluginId, definitionVersion } = definition.identity;
  if (pluginId !== "customers" || definitionVersion !== "0.1.0" || definition.extensions.length !== 4) throw Error("Unexpected Customer release");
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Expected local operator port");
  const origin = `http://127.0.0.1:${port}`;
  const mappings = Object.entries(pins).map(([extensionId, { digest }]): ArtifactMapping => {
    const artifactKey = `customers.${extensionId}`;
    if (!definition.extensions.some((item) => item.id === extensionId && item.artifactKey === artifactKey)) throw Error(`Missing ${artifactKey}`);
    const container = `customer_${extensionId}`;
    const locator = `${origin}/artifacts/${container}.js`;
    return {
      definition,
      binding: { extensionId, artifactKey, artifactVersion: "browser-1", locator, loaderId: "mf-single-script", integrity: { algorithm: "sha256", digest } },
      host: "browser",
      publisherId,
      container,
      expose: "./factory",
      exportName: "factory",
      profile: "single-script",
      executableFiles: [locator],
    };
  });
  return {
    operatorId,
    trustedOperatorIds: [operatorId],
    trustedPublisherIds: [publisherId],
    trustedOrigins: [origin],
    mappings,
    limits: { timeoutMilliseconds: 3000, maximumBytes, maximumMappings: 4, maximumMetadataCharacters: 16_384, maximumReservations: 4 },
    diagnostics,
  };
}
