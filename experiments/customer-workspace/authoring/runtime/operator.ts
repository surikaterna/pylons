import { type ArtifactLoader, type PluginDefinition, parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import { createClock } from "../../../../packages/core/src/host.ts";
import { createRuntime, createVersionOwnership } from "../../../../packages/core/src/index.ts";
import type { LocalArtifact } from "./adapter.ts";
import { contract } from "./guards.ts";

const context = { authorizationId: "customer-trial" };
const revision = "local-1";
const definition = { pluginId: "customers", definitionVersion: "0.1.0" };
export const versionOwnership = createVersionOwnership();

function operatorPlan(plugin: PluginDefinition, artifacts: ReadonlyMap<string, LocalArtifact>) {
  const operatorBindings = plugin.extensions.map(({ id, artifactKey }) => {
    const artifact = artifacts.get(artifactKey);
    if (!artifact || !contract(artifactKey) || artifactKey !== `customers.${id}`) throw Error("unapproved artifact");
    return {
      extensionId: id,
      artifactKey,
      artifactVersion: revision,
      loaderId: "local",
      locator: `memory:${artifactKey}`,
      integrity: { algorithm: "sha256", digest: artifact.digest },
    } as const;
  });
  const selectedExtensions = operatorBindings.map(({ extensionId }) => extensionId);
  const parsed = parseResolvedPlan({
    schemaVersion: 3,
    inventory: { schemaVersion: 3, revision, installations: [{ definition, enabled: true, selectedExtensions, operatorBindings }] },
    definitions: [plugin],
    configs: [{ schemaVersion: 2, revision, definition, values: {} }],
    provenance: { sourceId: "local", revision, ...context },
  } satisfies ResolvedPlan);
  if (!parsed.success) throw Error(JSON.stringify(parsed.error));
  return parsed.data;
}

export async function install(plugin: PluginDefinition, artifacts: ReadonlyMap<string, LocalArtifact>, trace: string[], denied?: string) {
  const plan = operatorPlan(plugin, artifacts);
  const approved = new Set(plan.inventory.installations.flatMap((item) => item.operatorBindings));
  const loader: ArtifactLoader = {
    async load({ binding }) {
      trace.push(`load ${binding.artifactKey}`);
      const artifact = artifacts.get(binding.artifactKey);
      if (!approved.has(binding) || !artifact || binding.integrity.digest !== artifact.digest) return { success: false, error: { code: "denied" } };
      return { success: true, data: await artifact.load(trace) };
    },
  };
  const runtime = createRuntime({
    context,
    host: "browser",
    hostContractVersion: "1",
    clock: createClock(globalThis),
    versionOwnership,
    loader,
    policy: {
      async evaluate({ binding }) {
        if (!binding || !approved.has(binding) || binding.extensionId === denied) return { kind: "deny", code: "unauthorized" };
        return { kind: "allow" };
      },
    },
    bounds: { policy: 2000, load: 2000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 },
    supportedContributionKinds: ["ghost:view", "ghost:theme", "ghost:action"],
    hostCapabilities: [],
    securityStartupCapabilities: [],
    observer: { observe() {} },
    diagnostics: { write: ({ code }) => trace.push(code) },
  });
  if (!(await runtime.apply(plan)).success) {
    await runtime.shutdown();
    throw Error("apply failed");
  }
  return { ...runtime, reapply: () => runtime.apply(plan) };
}
