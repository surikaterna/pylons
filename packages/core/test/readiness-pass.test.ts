import { expect, test } from "bun:test";
import type { Capability, Disposable, Provider, Result } from "@pylons/contracts";
import { capability, capabilityDependency, deferred, extension, harness, type PluginFixture, plan, request, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };
const value: Result<null, never> = { success: true, data: null };
const unavailable: Result<never, { code: "unavailable" }> = { success: false, error: { code: "unavailable" } };
const cancelled: Result<never, { code: "cancelled" }> = { success: false, error: { code: "cancelled" } };
const tuple = (id: string): Capability => ({ ...capability, capabilityId: id });
const host = tuple("leaf-host");
const leaf = tuple("leaf");
const echo: Provider = { invoke: async () => value };

function node(provided: Capability, ...requires: Capability[]): PluginFixture {
  const dependencies = requires.map((needed) => capabilityDependency(needed));
  return { id: provided.capabilityId, entries: [extension("entry", dependencies, [provided])] };
}

function graphFixture(nodes: readonly PluginFixture[], provider = echo) {
  const initial = plan(nodes);
  const handles = new Map<string, Disposable>();
  const state = { reads: 0, routes: 0, policies: 0, hostReady: true, competing: () => false };
  const h = harness(
    initial,
    {
      async activate(context) {
        const { pluginId } = context.generation.definition;
        const registration = context.providers.register(tuple(pluginId), provider);
        if (!registration.success) throw new Error(registration.error.code);
        handles.set(pluginId, registration.data);
        return { success: true, data: { cleanup: async () => ok } };
      },
      async policy() {
        state.policies++;
        return { kind: "allow" };
      },
    },
    {
      hostCapabilities: [
        {
          capability: host,
          provider: echo,
          isReady() {
            state.reads++;
            return state.hostReady;
          },
        },
        {
          capability: leaf,
          provider: echo,
          isReady() {
            state.routes++;
            return state.competing();
          },
        },
      ],
    },
  );
  const withdraw = (id: Capability) => {
    const handle = handles.get(id.capabilityId);
    if (!handle) throw new Error("expected an active registration");
    handle.dispose();
  };
  return { ...h, initial, state, withdraw };
}

test.each([0, 1, 2, 4])("warm demand visits the leaf once per decision at depth %i", async (depth) => {
  const chain = [capability, ...Array.from({ length: depth }, (_, i) => tuple(`child-${i}`)), host];
  const nodes = chain.slice(0, -1).map((current, i) => {
    const needed = chain[i + 1];
    if (!needed) throw new Error("expected the next edge");
    return node(current, needed);
  });
  const h = graphFixture(nodes);
  expect(await h.runtime.apply(h.initial)).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  const before = h.counts();
  expect(before.activations).toBe(depth + 1);
  const policies = h.state.policies;
  h.state.reads = 0;
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  expect(h.state.reads).toBe(2);
  expect(h.state.policies - policies).toBe(1);
  expect(h.counts()).toEqual(before);
  await h.runtime.shutdown();
});

test("a shared diamond skips descent but still samples each live capability edge", async () => {
  const left = tuple("left");
  const right = tuple("right");
  const nodes = [node(capability, left, right), node(left, leaf), node(right, leaf)];
  const h = graphFixture([...nodes, node(leaf, host)]);
  expect(await h.runtime.apply(h.initial)).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  const before = h.counts();
  h.state.reads = 0;
  h.state.routes = 0;
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  expect(h.state.reads).toBe(2);
  h.state.routes = 0;
  h.state.competing = () => h.state.routes === 2;
  expect((await h.runtime.demand(capability, signal())).success).toBe(false);
  h.state.competing = () => false;
  h.state.hostReady = false;
  expect((await h.runtime.demand(capability, signal())).success).toBe(false);
  h.state.hostReady = true;
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  h.withdraw(leaf);
  h.state.competing = () => true;
  expect(await h.runtime.demand(capability, signal())).toEqual(unavailable);
  expect(h.counts()).toEqual(before);
  expect(await h.runtime.apply(plan(nodes, "host-substitute"))).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  h.state.competing = () => false;
  expect(await h.runtime.apply(plan([...nodes, node(leaf, host)], "plugin-restored"))).toEqual(ok);
  expect(await h.runtime.demand(leaf, signal())).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  expect(h.counts().activations).toBeGreaterThan(before.activations);
  await h.runtime.shutdown();
});

test("required self-cycle and missing edges stay blocked; optional missing edges do not block", async () => {
  const cycle = tuple("self-cycle");
  const missing = tuple("missing");
  const absent = tuple("absent");
  const initial = plan([node(cycle, cycle), node(missing, absent), { id: "optional", entries: [extension("entry", [capabilityDependency(absent, false)])] }]);
  const h = harness(initial);
  expect(await h.runtime.apply(initial)).toEqual(ok);
  for (const blocked of [cycle, missing]) expect((await h.runtime.demand(blocked, signal())).success).toBe(false);
  expect(h.runtime.snapshots().map(({ failureCode }) => failureCode)).toEqual(["dependency-cycle", "dependency-missing", undefined]);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  expect(h.counts()).toMatchObject({ loads: 1, activations: 1, calls: 1 });
  await h.runtime.shutdown();
});

test("provider method lookup cannot enter a method after withdrawing its required generation", async () => {
  let beforeEntry = () => {};
  const provider: Provider = {
    get invoke(): Provider["invoke"] {
      beforeEntry();
      return async function (this: Provider) {
        expect(this).toBe(provider);
        calls++;
        return value;
      };
    },
  };
  let calls = 0;
  const h = graphFixture([node(capability, leaf), node(leaf, host)], provider);
  expect(await h.runtime.apply(h.initial)).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  expect(await h.runtime.invoke(capability, null, request())).toEqual(value);
  beforeEntry = () => h.withdraw(leaf);
  expect(await h.runtime.invoke(capability, null, request())).toEqual(unavailable);
  expect(calls).toBe(1);
  await h.runtime.shutdown();
});

test.each(["withdraw-target", "withdraw-leaf", "cancel", "revoke"])("invocation checks %s from the settlement cancellation read", async (action) => {
  const entered = deferred<void>();
  const finish = deferred<typeof value>();
  const h = graphFixture([node(capability, leaf), node(leaf, host)], {
    invoke() {
      entered.resolve();
      return finish.promise;
    },
  });
  expect(await h.runtime.apply(h.initial)).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  let settled = false;
  let cleanup: ReturnType<typeof h.runtime.revoke> | undefined;
  const caller = {
    get cancelled() {
      if (!settled) return false;
      h.withdraw(action === "withdraw-target" ? capability : leaf);
      if (action === "revoke") cleanup = h.runtime.revoke();
      return action === "cancel" || action === "revoke";
    },
    onCancel: signal().onCancel,
  };
  const pending = h.runtime.invoke(capability, null, request("test", caller));
  await entered.promise;
  settled = true;
  finish.resolve(value);
  expect(await pending).toEqual(action === "cancel" ? cancelled : unavailable);
  if (cleanup) expect(await cleanup).toEqual(ok);
  await h.runtime.shutdown();
});
