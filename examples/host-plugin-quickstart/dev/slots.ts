import { type DefinitionRef, parsePluginDefinition } from "@pylons/contracts";
import { parseCatalog } from "../local-plan.js";
import { composeCatalog, definitionDigest } from "../operator-catalog.js";
import { sameDefinition } from "../title-contract.js";
import type { trustedPeer } from "./peer.js";

type Catalog = Awaited<ReturnType<ReturnType<typeof trustedPeer>["catalog"]>>;

async function matchingBuild(definition: DefinitionRef, definitions: ReturnType<typeof parseCatalog>, catalog: Catalog) {
  const local = definitions.find(({ identity }) => sameDefinition(identity, definition));
  const row = catalog.plugins.find(({ name, version }) => name === definition.pluginId && version === definition.definitionVersion);
  const remote = parsePluginDefinition(row?.definition);
  if (!local || !remote.success || (await definitionDigest(local)) !== (await definitionDigest(remote.data))) {
    throw new Error(`Devhost does not match approved local definition ${definition.pluginId}`);
  }
  if (Boolean(row?.build) !== local.extensions.length > 0) throw new Error(`Invalid devhost build for ${definition.pluginId}`);
  return { local, build: row?.build };
}

export async function approvedSlots(operatorCatalog: unknown, peerCatalog: Catalog) {
  const { packages, approvals } = await composeCatalog(location.origin, operatorCatalog);
  const definitions = parseCatalog(packages);
  const byApproval = await Promise.all(
    approvals.map(async ({ definition, bindings }) => {
      const { local, build } = await matchingBuild(definition, definitions, peerCatalog);
      return bindings.map((binding) => {
        const extension = local.extensions.find(({ id }) => id === binding.extensionId);
        if (!build || extension?.activation.kind !== "demand-capability") throw new Error("Missing local demand slot");
        return { definition, binding, initial: build, provider: extension.activation.capability };
      });
    }),
  );
  const slots = byApproval.flat();
  // This app has a single executable slot per approving definition. The feed
  // identifies package builds, not individual extensions.
  if (new Set(slots.map(({ definition }) => definition.pluginId)).size !== slots.length) throw new Error("Ambiguous local dev slot");
  return { packages, approvals, slots };
}

export type Slot = Awaited<ReturnType<typeof approvedSlots>>["slots"][number];
