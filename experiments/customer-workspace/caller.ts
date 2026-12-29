import { createHash } from "node:crypto";
import { type PluginFactory, parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import { createRuntime } from "@pylons/core";
import { createClock } from "@pylons/core/host";
import type { Connect, OutboundHost } from "./outbound.ts";
import { retire, versionOwnership } from "./provider.ts";
import type { Rename } from "./request.ts";

const context = { authorizationId: "trusted-caller-trial" };

function callerPlan(id: string) {
  const definition = { pluginId: id, definitionVersion: "1" };
  const extension = {
    id,
    artifactKey: id,
    hosts: ["server"],
    hostContractVersion: "1",
    provides: [],
    dependencies: [],
    activation: { kind: "startup" },
  } as const;
  const digest = createHash("sha256").update(id).digest("hex");
  const binding = {
    extensionId: id,
    artifactKey: id,
    artifactVersion: "1",
    locator: `memory:${id}`,
    loaderId: "caller-trial",
    integrity: { algorithm: "sha256", digest },
  } as const;
  const plan = parseResolvedPlan({
    schemaVersion: 3,
    inventory: {
      schemaVersion: 3,
      revision: "1",
      installations: [{ definition, enabled: true, selectedExtensions: [id], operatorBindings: [binding] }],
    },
    definitions: [{ schemaVersion: 1, identity: { ...definition, name: id }, contributions: [], extensions: [extension], dependencies: [] }],
    configs: [{ schemaVersion: 2, revision: "1", definition, values: {} }],
    provenance: { sourceId: "fixture", revision: "1", authorizationId: context.authorizationId },
  } satisfies ResolvedPlan);
  if (!plan.success) throw Error("invalid caller plan");
  return { plan: plan.data, binding };
}

function consumer(connect: Connect, watchCustomer: ReturnType<OutboundHost["bindFeed"]>, customerViewed: (id: string) => Promise<void>) {
  const host = connect("host");
  const plugin = connect("plugin");
  return {
    host,
    plugin,
    watchCustomer,
    customerViewed,
    renameHost: (input: Rename) => host.renameCustomer(input),
    renamePlugin: (input: Rename) => plugin.renameCustomer(input),
  };
}

function callerRuntime(id: string, host: OutboundHost, factory: PluginFactory) {
  const { plan, binding } = callerPlan(id);
  const runtime = createRuntime({
    context,
    host: "server",
    hostContractVersion: "1",
    versionOwnership,
    bounds: { policy: 2000, load: 2000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 },
    clock: createClock(globalThis),
    policy: {
      async evaluate(request) {
        return request.binding?.locator === binding.locator ? { kind: "allow" } : { kind: "deny", code: "unauthorized" };
      },
    },
    loader: {
      async load(request) {
        if (request.binding.locator !== binding.locator || request.binding.integrity.digest !== binding.integrity.digest) {
          return { success: false, error: { code: "integrity-mismatch" } };
        }
        return { success: true, data: factory };
      },
    },
    observer: { observe() {} },
    diagnostics: { write: (event) => host.trace.push(event.code) },
    supportedContributionKinds: [],
    securityStartupCapabilities: [],
    hostCapabilities: [host.service, host.notices.service],
  });
  return { runtime, plan };
}

export async function activateCaller(id: string, host: OutboundHost, refuse?: (actions: ReturnType<typeof consumer>) => void) {
  const grant = new AbortController();
  let actions: ReturnType<typeof consumer> | undefined;
  const factory: PluginFactory = {
    async activate(scope) {
      const lifetime = new AbortController();
      scope.resources.own({
        async cleanup() {
          lifetime.abort();
          host.trace.push(`dispose ${id}`);
          return { success: true, data: undefined };
        },
      });
      const authority = { caller: runtime, lifetime: lifetime.signal, grant: grant.signal };
      actions = consumer(host.bind(authority), host.bindFeed(authority), host.bindNotice(authority));
      if (refuse) {
        refuse(actions);
        return { success: false, error: { code: "initialization-failed" } };
      }
      host.trace.push(`activate ${id}`);
      return {
        success: true,
        data: {
          async cleanup() {
            return { success: true, data: undefined };
          },
        },
      };
    },
  };
  const { runtime, plan } = callerRuntime(id, host, factory);
  try {
    if (!(await runtime.apply(plan)).success || !(await runtime.startup()).success || runtime.snapshots()[0]?.state !== "ready" || !actions) {
      throw Error("caller startup refused");
    }
    return { actions, revoke: () => grant.abort(), dispose: () => retire(runtime) };
  } catch (error) {
    await retire(runtime);
    throw error;
  }
}
