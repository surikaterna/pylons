import { type DiagnosticSink, type PluginDefinition, parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import type { LoaderOptions } from "../../../../packages/loader-mf/src/types.ts";

export const pin = Object.freeze({ bytes: 4737, digest: "118d0c6b5bc16506956265a1130e5ef0eb83347695718a5483857c73882b2e2f" });
export const container = "orders_editor";
export const filename = `${container}.js`;
export const maximumBytes = 16_384;
export const context = { authorizationId: "composition" };
const identity = { pluginId: "orders", definitionVersion: "1.0.0" };
const extensionId = "implementation";
const artifactKey = "orders.editor";
const revision = "browser-1";
const capability = { capabilityId: "private.orders.editor", contractVersion: "1.0.0" };
const definition: PluginDefinition = {
  schemaVersion: 1,
  identity: { ...identity, name: "Orders" },
  contributions: [{ id: artifactKey, kind: "private:implementation", required: true, metadata: { version: "1.0.0" }, provider: capability }],
  extensions: [
    {
      id: extensionId,
      artifactKey,
      hosts: ["browser"],
      hostContractVersion: "1",
      provides: [capability],
      dependencies: [],
      activation: { kind: "demand-capability", capability },
    },
  ],
  dependencies: [],
};

export function release(port: number, diagnostics: DiagnosticSink) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Expected local operator port");
  const origin = `http://127.0.0.1:${port}`;
  const locator = `${origin}/artifacts/${filename}`;
  const binding = {
    extensionId,
    artifactKey,
    artifactVersion: revision,
    loaderId: "mf-single-script",
    locator,
    integrity: { algorithm: "sha256", digest: pin.digest },
  } as const;
  const installation = { definition: identity, enabled: true, selectedExtensions: [extensionId], operatorBindings: [binding] };
  const plan = parseResolvedPlan({
    schemaVersion: 3,
    inventory: { schemaVersion: 3, revision, installations: [installation] },
    definitions: [definition],
    configs: [{ schemaVersion: 2, revision, definition: identity, values: {} }],
    provenance: { sourceId: "fixture", revision, ...context },
  } satisfies ResolvedPlan);
  if (!plan.success) throw Error(JSON.stringify(plan.error));
  const publisherId = "orders_publisher";
  const operatorId = "orders_operator";
  const options: LoaderOptions = {
    operatorId,
    trustedOperatorIds: [operatorId],
    trustedPublisherIds: [publisherId],
    trustedOrigins: [origin],
    mappings: [
      {
        definition,
        binding,
        host: "browser",
        publisherId,
        container,
        expose: "./factory",
        exportName: "factory",
        profile: "single-script",
        executableFiles: [locator],
      },
    ],
    limits: { timeoutMilliseconds: 3000, maximumBytes, maximumMappings: 1, maximumMetadataCharacters: 16_384, maximumReservations: 1 },
    diagnostics,
  };
  return { options, plan: plan.data };
}
