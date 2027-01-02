import { type Capability, type Extension, type PluginDefinition, parsePluginDefinition } from "@pylons/contracts";
import { emitClient } from "./client.js";
import { checkedHandler, emitUnit } from "./factory.js";
import { readPlugin } from "./reader.js";
import { fail } from "./source.js";

type Service = ReturnType<typeof readPlugin>["services"][number];

function executable(pluginId: string, item: Service) {
  const capability: Capability = { capabilityId: `${pluginId}.${item.id}`, contractVersion: "1" };
  const extension: Extension = {
    id: item.id,
    artifactKey: capability.capabilityId,
    hosts: ["browser"],
    hostContractVersion: "1",
    provides: [capability],
    activation: item.startup ? { kind: "startup" } : { kind: "demand-capability", capability },
    dependencies: [],
  };
  const binding = { extensionId: extension.id, artifactKey: extension.artifactKey, capability, handler: item.handler };
  return { extension, binding };
}

function describe(plugin: ReturnType<typeof readPlugin>) {
  const executables = plugin.services.map((service) => executable(plugin.identity.pluginId, service));
  const result = parsePluginDefinition({
    schemaVersion: 1,
    identity: plugin.identity,
    contributions: plugin.contributions.map(({ id, kind, required, data, reference, serviceId }) => {
      const target = executables.find(({ binding }) => binding.extensionId === serviceId);
      if (!target || target.extension.activation.kind !== "demand-capability") fail(reference, "reference a local demand service");
      return { id, kind, required, metadata: { data, requires: [target.binding.capability] } };
    }),
    extensions: executables.map(({ extension }) => extension),
    dependencies: [],
  } satisfies PluginDefinition);
  if (!result.success) fail(plugin.node, `correct the v1 definition: ${result.error.code}`);
  return { definition: result.data, bindings: executables.map(({ binding }) => binding) };
}

export function extract(entry: string) {
  return describe(readPlugin(entry));
}

export function generate(entry: string) {
  const plugin = readPlugin(entry);
  const result = describe(plugin);
  const units = result.bindings.map((binding) => emitUnit(plugin, binding));
  return { ...result, units };
}

export function generateWithClients(entry: string) {
  const plugin = readPlugin(entry);
  const result = describe(plugin);
  const handlers = result.bindings.map((binding) => ({ binding, handler: checkedHandler(plugin, binding) }));
  const units = handlers.map(({ binding, handler }) => emitUnit(plugin, binding, handler));
  const clients = handlers.map(({ binding, handler }) => emitClient(binding, handler.shape));
  return { ...result, units, clients };
}
