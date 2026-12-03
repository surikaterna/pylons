import type { PluginDefinition } from "./definition.js";
import type { ConfigSideband, InstallationInventory } from "./installation.js";

export type ResolvedPlan = {
  readonly schemaVersion: 2;
  readonly inventory: InstallationInventory;
  readonly definitions: readonly PluginDefinition[];
  readonly configs: readonly ConfigSideband[];
  readonly provenance: { readonly sourceId: string; readonly revision: string; readonly authorizationId: string };
};
