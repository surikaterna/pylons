import { parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import { createClock } from "../../../packages/core/src/host.ts";
import { createRuntime } from "../../../packages/core/src/index.ts";
import type { Customer, Lookup } from "../authoring/contracts.ts";
import { factory } from "../authoring/runtime/adapter.ts";
import { definition } from "../authoring/runtime/generated.ts";
import { guards, object } from "../authoring/runtime/guards.ts";
import { versionOwnership } from "../authoring/runtime/operator.ts";

const context = { authorizationId: "customer-refresh" };
export const key = "customers.records";
export const target = { capabilityId: key, contractVersion: "1" };
export const guard = guards[key];

function planFor(digest: string) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error("Invalid candidate");
  const extension = definition.extensions.find((entry) => entry.id === "records" && entry.artifactKey === key);
  if (!extension) throw Error("Missing records extension");
  const identity = { ...definition.identity, pluginId: `refresh-${digest}` };
  const ref = { pluginId: identity.pluginId, definitionVersion: identity.definitionVersion };
  const binding = {
    extensionId: extension.id,
    artifactKey: key,
    artifactVersion: digest,
    locator: `/records/${digest}.js`,
    loaderId: "refresh",
    integrity: { algorithm: "sha256", digest },
  } as const;
  const installation = { definition: ref, enabled: true, selectedExtensions: [extension.id], operatorBindings: [binding] };
  const parsed = parseResolvedPlan({
    schemaVersion: 3,
    inventory: { schemaVersion: 3, revision: digest, installations: [installation] },
    definitions: [{ ...definition, identity, extensions: [extension], contributions: [] }],
    configs: [{ schemaVersion: 2, revision: digest, definition: ref, values: {} }],
    provenance: { sourceId: "refresh", revision: digest, ...context },
  } satisfies ResolvedPlan);
  if (!parsed.success) throw Error("Invalid records plan");
  return parsed.data;
}

function handler(module: unknown): module is { records(input: Lookup): Promise<Customer> } {
  return object(module) && typeof module.records === "function";
}

export type ImportRecords = (url: string) => Promise<unknown>;

export async function candidate(digest: string, trace: string[], load: ImportRecords) {
  const plan = planFor(digest);
  const approved = plan.inventory.installations[0]?.operatorBindings[0];
  if (!approved) throw Error("Missing binding");
  const runtime = createRuntime({
    context,
    host: "browser",
    hostContractVersion: "1",
    versionOwnership,
    clock: createClock(globalThis),
    loader: {
      async load({ binding }) {
        if (binding !== approved || binding.integrity.digest !== digest) return { success: false, error: { code: "denied" } };
        trace.push(`load ${key}`);
        const module = await load(binding.locator);
        if (!handler(module)) return { success: false, error: { code: "denied" } };
        return { success: true, data: factory(target, guard, module.records, trace) };
      },
    },
    policy: {
      async evaluate({ binding }) {
        return binding === approved ? { kind: "allow" } : { kind: "deny", code: "unauthorized" };
      },
    },
    bounds: { policy: 2000, load: 2000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 },
    supportedContributionKinds: [],
    hostCapabilities: [],
    securityStartupCapabilities: [],
    observer: { observe() {} },
    diagnostics: { write: ({ code }) => trace.push(code) },
  });
  if (!(await runtime.apply(plan)).success) {
    await runtime.shutdown();
    throw Error("Records apply failed");
  }
  return runtime;
}
