import { type Capability, type Contribution, type Extension, type PluginDefinition, parsePluginDefinition } from "../../../../packages/contracts/src/index.ts";
import { readPlugin } from "./reader.ts";
import { fail } from "./source.ts";

type Plugin = ReturnType<typeof readPlugin>;
type Executable = Plugin["services"][number];

function capability(plugin: Plugin, id: string): Capability {
  return { capabilityId: `${plugin.identity.pluginId}.${id}`, contractVersion: "1" };
}

function metadata(plugin: Plugin, item: Plugin["contributions"][number]): Contribution {
  const common = { id: item.id, required: true };
  switch (item.kind) {
    case "view":
      return { ...common, kind: "ghost:view", metadata: { title: item.title, requires: item.requires.map(({ id }) => capability(plugin, id)) } };
    case "theme":
      return { ...common, kind: "ghost:theme", metadata: { tokens: item.tokens } };
    case "action":
      return { ...common, kind: "ghost:action", metadata: {}, provider: capability(plugin, item.id) };
  }
}

function executable(plugin: Plugin, item: Executable) {
  const provided = capability(plugin, item.id);
  const extension: Extension = {
    id: item.id,
    artifactKey: provided.capabilityId,
    hosts: ["browser"],
    hostContractVersion: "1",
    provides: [provided],
    activation: item.startup ? { kind: "startup" } : { kind: "demand-capability", capability: provided },
    dependencies: [],
  };
  const binding = { extensionId: extension.id, artifactKey: extension.artifactKey, capability: provided, handler: item.handler };
  return { extension, binding };
}

export function extract(entry: "plugin.ts" | "alternate.ts" = "plugin.ts") {
  const plugin = readPlugin(entry);
  const actions = plugin.contributions.filter((item) => item.kind === "action");
  const executables = [...plugin.services, ...actions].map((item) => executable(plugin, item));
  const result = parsePluginDefinition({
    schemaVersion: 1,
    identity: plugin.identity,
    contributions: plugin.contributions.map((item) => metadata(plugin, item)),
    extensions: executables.map(({ extension }) => extension),
    dependencies: [],
  } satisfies PluginDefinition);
  if (!result.success) fail(plugin.node, `reduce or correct the RC2 definition: ${result.error.code}`);
  return { definition: result.data, bindings: executables.map(({ binding }) => binding) };
}
