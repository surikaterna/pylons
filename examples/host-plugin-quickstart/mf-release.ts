import type { ArtifactBinding, DiagnosticSink, PluginDefinition } from "@pylons/contracts";
import type { LoaderOptions } from "@pylons/loader-mf/browser";
import type { Approval } from "./operator-catalog.js";
import { sameDefinition } from "./title-contract.js";

export const mfRelease = {
  artifactPath: "/artifacts/slugify-title.js",
  container: "example_slugify_title",
  expose: "./factory",
  exportName: "factory",
  digest: "f7754cdcfa38875b1d51bcb6c441d61b475fdc4c47e6ec27525c32c071e5cd3a",
};

export function localBinding(origin: string): ArtifactBinding {
  return {
    extensionId: "provider",
    artifactKey: "factory",
    artifactVersion: "2.0.0",
    locator: new URL(mfRelease.artifactPath, origin).href,
    loaderId: "mf-single-script",
    integrity: { algorithm: "sha256", digest: mfRelease.digest },
  };
}

export function localLoaderOptions(
  origin: string,
  definitions: readonly PluginDefinition[],
  approvals: readonly Approval[],
  diagnostics: DiagnosticSink,
): LoaderOptions {
  return {
    operatorId: "local_operator",
    trustedOperatorIds: ["local_operator"],
    trustedPublisherIds: ["local_title_author"],
    trustedOrigins: [origin],
    mappings: approvals.flatMap(({ definition, bindings }) => {
      const approved = definitions.find(({ identity }) => sameDefinition(identity, definition));
      if (!approved) return [];
      return bindings.map((binding) => ({
        definition: approved,
        binding,
        host: "browser",
        publisherId: "local_title_author",
        container: mfRelease.container,
        expose: mfRelease.expose,
        exportName: mfRelease.exportName,
        profile: "single-script",
        executableFiles: [binding.locator],
      }));
    }),
    limits: { timeoutMilliseconds: 3000, maximumBytes: 16_384, maximumMappings: 4, maximumMetadataCharacters: 16_384, maximumReservations: 4 },
    diagnostics,
  };
}
