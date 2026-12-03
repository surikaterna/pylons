import { parsePluginDefinition } from "@pylons/contracts";
import { parseCatalog } from "../local-plan.js";
import { composeCatalog, definitionDigest } from "../operator-catalog.js";
import { sameDefinition } from "../title-contract.js";
import type { trustedPeer } from "./peer.js";

type Catalog = Awaited<ReturnType<ReturnType<typeof trustedPeer>["catalog"]>>;

export async function approvedSlots(operatorCatalog: unknown, peerCatalog: Catalog) {
  const { packages, approvals } = await composeCatalog(location.origin, operatorCatalog);
  const definitions = parseCatalog(packages);
  const slots = await Promise.all(
    approvals.flatMap(({ definition, bindings }) =>
      bindings.map(async (binding) => {
        const local = definitions.find(({ identity }) => sameDefinition(identity, definition));
        const row = peerCatalog.plugins.find(({ name, version }) => name === definition.pluginId && version === definition.definitionVersion);
        const remote = parsePluginDefinition(row?.definition);
        if (!local || !remote.success || !row?.build || (await definitionDigest(local)) !== (await definitionDigest(remote.data))) {
          throw new Error(`Devhost does not match approved local slot ${definition.pluginId}/${binding.extensionId}`);
        }
        const extension = local.extensions.find(({ id }) => id === binding.extensionId);
        if (extension?.activation.kind !== "demand-capability") throw new Error("Missing local demand slot");
        return { definition, binding, initial: row.build, provider: extension.activation.capability };
      }),
    ),
  );
  // This app has a single executable slot per approving definition. The feed
  // identifies package builds, not individual extensions.
  if (new Set(slots.map(({ definition }) => definition.pluginId)).size !== slots.length) throw new Error("Ambiguous local dev slot");
  return { packages, approvals, slots };
}

export type Slot = Awaited<ReturnType<typeof approvedSlots>>["slots"][number];
