import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type Capability, parseResolvedPlan, type VerifiedContext } from "@pylons/contracts";
import { definitionIdentity, stateMetadata } from "../watchlist.generated.ts";

export const capability: Capability = { capabilityId: `${definitionIdentity.pluginId}.service`, contractVersion: "1" };
export const revision = "experimental-watchlist-startup";
const locator = new URL("../handlers.ts", import.meta.url);

export async function planFor(context: VerifiedContext) {
  const digest = createHash("sha256")
    .update(await readFile(locator))
    .digest("hex");
  const definition = definitionIdentity;
  const extension = {
    id: stateMetadata.slot,
    artifactKey: stateMetadata.slot,
    hosts: ["cli"],
    hostContractVersion: "1",
    provides: [capability],
    dependencies: [],
    activation: { kind: "startup" },
  };
  const binding = {
    extensionId: extension.id,
    artifactKey: extension.artifactKey,
    artifactVersion: digest,
    locator: locator.href,
    loaderId: "experimental-local-watchlist",
    integrity: { algorithm: "sha256", digest },
  };
  const { scope } = context;
  const expires = Date.now() + 60_000;
  const parsed = parseResolvedPlan({
    schemaVersion: 1,
    inventory: {
      schemaVersion: 1,
      scope,
      revision,
      validity: { freshUntil: expires, authorizedUntil: expires },
      installations: [{ definition, enabled: true, selectedExtensions: [extension.id], operatorBindings: [binding] }],
    },
    definitions: [
      { schemaVersion: 1, identity: { ...definition, name: "Experimental Order Watchlist" }, contributions: [], extensions: [extension], dependencies: [] },
    ],
    configs: [{ schemaVersion: 1, scope, revision, definition, values: {} }],
    provenance: { sourceId: "experimental-local-watchlist", revision, authorizationId: context.authorizationId },
  });
  if (!parsed.success) throw new Error("Invalid watchlist runtime plan");
  return { plan: parsed.data, binding };
}
