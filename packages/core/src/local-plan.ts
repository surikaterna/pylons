import {
  type ArtifactBinding,
  type JsonValue,
  type PluginDefinition,
  parseConfigSideband,
  parsePluginDefinition,
  type VerifiedContext,
} from "@pylons/contracts";
import type { PlanData } from "./candidate.js";
import { RuntimeConfigurationError } from "./runtime.js";

interface LocalPlugin {
  readonly definition: PluginDefinition;
  readonly bindings: readonly ArtifactBinding[];
  readonly values: JsonValue;
}

export interface LocalFramePlan {
  readonly revision: string;
  readonly plugins: readonly LocalPlugin[];
  readonly inventory?: never;
  readonly provenance?: never;
  readonly validity?: never;
}

export function constructLocalPlan(input: LocalFramePlan, context: VerifiedContext): PlanData {
  // Only accept local construction inputs, not an envelope with discarded source validity.
  if (
    !input ||
    Reflect.ownKeys(input).some((key) => key !== "revision" && key !== "plugins") ||
    "validity" in input ||
    "inventory" in input ||
    "provenance" in input
  )
    throw new RuntimeConfigurationError();
  const { revision, plugins } = input;
  if (typeof revision !== "string" || revision.length < 1 || revision.length > 256 || !Array.isArray(plugins)) throw new RuntimeConfigurationError();
  const entries = plugins.map((plugin: LocalPlugin) => snapshotPlugin(plugin, revision, context));
  if (new Set(entries.map(({ definition }) => definition.identity.pluginId)).size !== entries.length) throw new RuntimeConfigurationError();
  return {
    inventory: { revision, installations: entries.map(({ installation }) => installation) },
    definitions: entries.map(({ definition }) => definition),
    configs: entries.map(({ config }) => config),
  };
}

function snapshotPlugin(plugin: LocalPlugin, revision: string, context: VerifiedContext) {
  const definition = parsePluginDefinition(plugin.definition);
  if (!definition.success) throw new RuntimeConfigurationError();
  const { pluginId, definitionVersion } = definition.data.identity;
  const config = parseConfigSideband({
    schemaVersion: 1,
    scope: context.scope,
    revision,
    definition: { pluginId, definitionVersion },
    values: plugin.values,
  });
  if (!config.success) throw new RuntimeConfigurationError();
  const operatorBindings = Object.freeze(plugin.bindings.map((binding) => snapshotBinding(binding, definition.data)));
  const selectedExtensions = Object.freeze(operatorBindings.map(({ extensionId }) => extensionId));
  if (new Set(selectedExtensions).size !== selectedExtensions.length) throw new RuntimeConfigurationError();
  return {
    definition: definition.data,
    config: config.data,
    installation: Object.freeze({ definition: config.data.definition, enabled: true, selectedExtensions, operatorBindings }),
  };
}

function snapshotBinding(binding: ArtifactBinding, definition: PluginDefinition): ArtifactBinding {
  if (!definition.extensions.some(({ id, artifactKey }) => id === binding.extensionId && artifactKey === binding.artifactKey))
    throw new RuntimeConfigurationError();
  // Bindings are supplied by the trusted local operator, not by author code.
  return Object.freeze({ ...binding, integrity: Object.freeze({ ...binding.integrity }) });
}
