import { expect, test } from "bun:test";
import type { ActivationContext, Disposable, Provider, Result } from "@pylons/contracts";
import type { CoreFailure, HostCapability } from "../src/types.js";
import { capability, capabilityDependency, extension, harness, type PluginFixture, plan, pluginDependency, request, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };
const unavailable: Result<never, CoreFailure> = { success: false, error: { code: "unavailable" } };
const blocked: Result<never, { code: "blocked" }> = { success: false, error: { code: "blocked" } };
const provider: Provider = { invoke: async () => ({ success: true, data: null }) };
const dependency = { ...capability, capabilityId: "dependency" };
const host = { ...capability, capabilityId: "host" };

function register(context: ActivationContext, tuple: typeof capability): Disposable {
  const result = context.providers.register(tuple, provider);
  if (!result.success) throw new Error(result.error.code);
  return result.data;
}

function hostPort(tuple: typeof capability, onReady: () => void): HostCapability {
  return {
    capability: tuple,
    provider,
    isReady() {
      onReady();
      return true;
    },
  };
}

test.each(["cancel", "revoke", "shutdown"])("host-only demand checks %s after its readiness query", async (action) => {
  const caller = signal();
  const initial = plan([]);
  let onReady = () => {};
  const { runtime, counts } = harness(initial, {}, { hostCapabilities: [hostPort(capability, () => onReady())] });
  expect(await runtime.apply(initial)).toEqual(ok);
  expect(await runtime.demand(capability, caller)).toEqual(ok);
  let cleanup: ReturnType<typeof runtime.shutdown> | undefined;
  // Inject reentry defensively; readiness ports are only supported as read-only queries.
  onReady = () => {
    caller.cancel();
    if (action !== "cancel") cleanup = runtime[action]();
  };
  expect(await runtime.demand(capability, caller)).toEqual(action === "cancel" ? { success: false, error: { code: "cancelled" } } : unavailable);
  onReady = () => {};
  if (cleanup) expect(await cleanup).toEqual(ok);
  if (action === "revoke") expect(await runtime.apply(initial)).toEqual(ok);
  if (action !== "shutdown") expect(await runtime.demand(capability, signal())).toEqual(ok);
  expect(counts()).toMatchObject({ loads: 0, activations: 0 });
  expect(await runtime.shutdown()).toEqual(ok);
});

function receiptFixture(edge: "capability" | "plugin", startup: boolean) {
  const requires = edge === "capability" ? capabilityDependency(dependency) : pluginDependency("required");
  const extra: readonly PluginFixture[] =
    edge === "plugin" ? [{ id: "duplicate", entries: [{ ...extension("dup", [], [dependency]), activation: { kind: "startup" } }] }] : [];
  const main = extension("main", [requires, capabilityDependency(host)]);
  const initial = plan([
    { id: "required", entries: [extension("required", [], [dependency])] },
    { id: "main", entries: [startup ? { ...main, activation: { kind: "startup" } } : main] },
    ...extra,
  ]);
  const registrations = new Map<string, Disposable>();
  const hooks = { policy: () => {}, host: () => {}, security: () => {} };
  let policies = 0;
  let cleanups = 0;
  const security = { ...host, capabilityId: "security" };
  const cleanup = async () => {
    cleanups++;
    return ok;
  };
  const h = harness(
    initial,
    {
      async activate(context) {
        const { pluginId } = context.generation.definition;
        registrations.set(pluginId, register(context, pluginId === "main" ? capability : dependency));
        return { success: true, data: { cleanup } };
      },
      async policy() {
        policies++;
        hooks.policy();
        return { kind: "allow" };
      },
    },
    {
      hostCapabilities: [hostPort(host, () => hooks.host()), hostPort(security, () => hooks.security())],
      securityStartupCapabilities: startup ? [security] : [],
    },
  );
  const withdraw = (id: string) => {
    const registration = registrations.get(id);
    if (!registration) throw new Error(`expected registration for ${id}`);
    registration.dispose();
  };
  return { ...h, initial, hooks, withdraw, policies: () => policies, cleanups: () => cleanups };
}

test.each(["capability", "plugin"])("a final caller read cannot hide withdrawal of a required %s provider", async (edge: "capability" | "plugin") => {
  const h = receiptFixture(edge, false);
  expect(await h.runtime.apply(h.initial)).toEqual(ok);
  if (edge === "plugin") expect(await h.runtime.startup()).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  const prior = h.counts();
  const policies = h.policies();
  let admitted = false;
  let sampled = false;
  h.hooks.policy = () => {
    admitted = true;
  };
  h.hooks.host = () => {
    sampled ||= admitted;
  };
  const outcome = await h.runtime.demand(capability, {
    get cancelled() {
      if (sampled) h.withdraw("required");
      return false;
    },
    onCancel: signal().onCancel,
  });
  expect(sampled).toBe(true);
  expect(outcome).toEqual(unavailable);
  expect(h.policies()).toBe(policies + 1);
  expect(await h.runtime.demand(capability, signal())).toEqual(unavailable);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  expect(h.counts()).toEqual(prior);
  expect(h.cleanups()).toBe(0);
  if (edge === "plugin") expect(h.runtime.snapshots().find((entry) => entry.generation.definition.pluginId === "duplicate")?.state).toBe("ready");
  expect(await h.runtime.revoke()).toEqual(ok);
  expect(h.cleanups()).toBe(prior.activations);
  expect(await h.runtime.apply(h.initial)).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  expect(await h.runtime.shutdown()).toEqual(ok);
  expect(h.cleanups()).toBe(prior.activations + 2);
});

test("startup cannot certify a required provider withdrawn by a later security readiness query", async () => {
  const h = receiptFixture("capability", true);
  expect(await h.runtime.apply(h.initial)).toEqual(ok);
  expect(await h.runtime.startup()).toEqual(ok);
  const prior = h.counts();
  h.hooks.security = () => h.withdraw("required");
  expect(await h.runtime.startup()).toEqual(blocked);
  h.hooks.security = () => {};
  expect(await h.runtime.startup()).toEqual(blocked);
  expect(await h.runtime.demand(capability, signal())).toEqual(unavailable);
  expect(h.counts()).toEqual(prior);
  expect(h.cleanups()).toBe(0);
  expect(await h.runtime.shutdown()).toEqual(ok);
  expect(h.cleanups()).toBe(2);
});
