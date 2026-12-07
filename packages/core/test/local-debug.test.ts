import { expect, test } from "bun:test";
import type { ActivatedInstance, ActivationContext, InvocationContext, LifecycleEvent, Provider, RuntimeState } from "@pylons/contracts";
import { createLocalDebugRuntime, type LocalDebugOptions, type LocalDebugRuntime } from "../src/local-debug.js";
import { RuntimeConfigurationError } from "../src/runtime.js";
import { capability, deferred, flush, plan, request, signal, TestClock } from "./fixtures.js";
import { providerActivation, TrackedSignal } from "./invocation-cancellation-fixtures.js";

class RecordingClock extends TestClock {
  readonly delays: number[] = [];
  override schedule(delay: number, callback: () => void) {
    this.delays.push(delay);
    return super.schedule(delay, callback);
  }
}

function frame() {
  const clock = new RecordingClock();
  const lifetime = new TrackedSignal();
  const completion = deferred<{ success: true; data: string }>();
  const entered = deferred<InvocationContext>();
  const events: LifecycleEvent[] = [];
  const state = { policy: 0, loads: 0, reserves: 0, invocations: 0 };
  const candidate = plan();
  const plugins = candidate.definitions.map((definition) => ({
    definition,
    bindings: candidate.inventory.installations.find(({ definition: ref }) => ref.pluginId === definition.identity.pluginId)?.operatorBindings ?? [],
    values: {},
  }));
  const context = { authorizationId: "verified" };
  const activate = providerActivation({
    invoke(_input, context) {
      state.invocations++;
      entered.resolve(context);
      return completion.promise;
    },
  });
  const options = frameOptions({ clock, lifetime, state, context, events, plugins, activate });
  return { options, clock, lifetime, completion, entered, events, state, candidate };
}

function frameOptions({
  clock,
  lifetime,
  state,
  context,
  events,
  plugins,
  activate,
}: {
  clock: RecordingClock;
  lifetime: TrackedSignal;
  state: { policy: number; loads: number; reserves: number };
  context: LocalDebugOptions["context"];
  events: LifecycleEvent[];
  plugins: LocalDebugOptions["plan"]["plugins"];
  activate: ReturnType<typeof providerActivation>;
}): LocalDebugOptions {
  return {
    clock,
    lifetime,
    context,
    host: "browser",
    hostContractVersion: "opaque",
    plan: { revision: "frame", plugins },
    bounds: { policy: 11, load: 21, activation: 31, replacement: 41, cleanup: 51 },
    supportedContributionKinds: [],
    securityStartupCapabilities: [],
    hostCapabilities: [],
    versionOwnership: { reserve: () => ++state.reserves === 1 },
    observer: { observe: (event) => events.push(event) },
    diagnostics: { write() {} },
    policy: {
      async evaluate(admission) {
        expect(admission.context).toEqual(context);
        expect(admission).not.toHaveProperty("validity");
        expect(admission.lifetime.cancelled).toBe(false);
        state.policy++;
        return { kind: "allow" };
      },
    },
    loader: {
      async load() {
        state.loads++;
        return { success: true, data: { activate } };
      },
    },
  };
}

test("local frame stays discoverable and only waits for cancellation while provider is pending", async () => {
  const { options, clock, lifetime, state, entered, completion, events } = frame();
  const runtime = createLocalDebugRuntime(options);
  expect(await runtime.prepared).toEqual({ success: true, data: undefined });
  expect(state.loads).toBe(0);
  expect(runtime.snapshots()[0]?.state).toBe("blocked");
  clock.advance(100_000);
  expect(runtime.metadata().map(({ pluginId }) => pluginId)).toEqual(["base"]);
  expect(await runtime.demand(capability, signal())).toEqual({ success: true, data: undefined });
  const invocation = runtime.invoke(capability, "", request());
  const context = await entered.promise;
  expect(clock.delays).toContain(21);
  expect(clock.delays).toContain(31);
  expect(new Set(clock.delays)).toEqual(new Set([11, 21, 31]));
  expect(clock.pending).toBe(0);
  expect(state.policy).toBeGreaterThan(1);
  expect(state.reserves).toBe(1);
  clock.advance(100_000);
  expect(context.cancellation.cancelled).toBe(false);
  lifetime.cancel();
  expect((await invocation).success).toBe(false);
  expect(context.cancellation.cancelled).toBe(true);
  expect(await runtime.shutdown()).toEqual({ success: true, data: undefined });
  expect(runtime.snapshots()[0]?.state).toBe("stopped");
  expect(clock.delays).toContain(51);
  expect(lifetime.subscriptions).toBe(0);
  const eventsAfterClose = events.length;
  completion.resolve({ success: true, data: "not delivered" });
  await flush();
  expect(await runtime.prepared).toEqual({ success: true, data: undefined });
  expect(runtime.metadata()).toEqual([]);
  expect((await runtime.invoke(capability, "", request())).success).toBe(false);
  expect(state.invocations).toBe(1);
  expect(events).toHaveLength(eventsAfterClose);
  expect(clock.pending).toBe(0);
});

test("local debug fixes host provider registration without caching readiness", async () => {
  const { options } = frame();
  const target = { capabilityId: "host", contractVersion: "opaque" };
  let ready = false;
  let reads = 0;
  const runtime = createLocalDebugRuntime({
    ...options,
    hostCapabilities: [
      {
        capability: target,
        get provider(): Provider {
          const registered = ++reads === 1;
          return {
            async invoke() {
              return { success: true, data: registered };
            },
          };
        },
        isReady: () => ready,
      },
    ],
  });
  expect(reads).toBe(1);
  expect((await runtime.prepared).success).toBe(true);
  expect((await runtime.invoke(target, null, request())).success).toBe(false);
  ready = true;
  expect(await runtime.invoke(target, null, request())).toEqual({ success: true, data: true });
  expect(reads).toBe(1);
  await runtime.shutdown();
});

test("local artifact admission still times out and provider never starts", async () => {
  const { options, clock, state } = frame();
  const entered = deferred<void>();
  let hold = false;
  const runtime = createLocalDebugRuntime({
    ...options,
    policy: {
      evaluate(request) {
        if (!hold) return options.policy.evaluate(request);
        entered.resolve();
        return new Promise(() => {});
      },
    },
  });
  expect((await runtime.prepared).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  hold = true;
  const blocked = runtime.invoke(capability, "", request());
  await entered.promise;
  expect(clock.pending).toBe(1);
  clock.advance(options.bounds.policy);
  expect(await blocked).toEqual({ success: false, error: { code: "unavailable" } });
  expect(state.invocations).toBe(0);
  await runtime.shutdown();
});

test("explicit revoke is terminal for a fixed frame even while its unbounded handler is pending", async () => {
  const f = frame();
  const runtime = createLocalDebugRuntime(f.options);
  expect((await runtime.prepared).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  const invoking = runtime.invoke(capability, "", request());
  const context = await f.entered.promise;
  f.clock.advance(86_400_000);
  expect(context.cancellation.cancelled).toBe(false);
  const revoking = runtime.revoke();
  expect(context.cancellation.cancelled).toBe(true);
  expect((await invoking).success).toBe(false);
  expect((await revoking).success).toBe(true);
  f.completion.resolve({ success: true, data: "stale" });
  expect((await runtime.prepared).success).toBe(true);
  expect(runtime.metadata()).toEqual([]);
  expect((await runtime.demand(capability, signal())).success).toBe(false);
  expect(f.state).toMatchObject({ loads: 1, invocations: 1 });
  await runtime.shutdown();
  expect(f.lifetime.subscriptions).toBe(0);

  const fresh = createLocalDebugRuntime(frame().options);
  expect((await fresh.prepared).success).toBe(true);
  expect((await fresh.demand(capability, signal())).success).toBe(true);
  await fresh.shutdown();
});

test("local debug rejects an invocation deadline before preparation", () => {
  const { options, state } = frame();
  expect(() =>
    createLocalDebugRuntime({
      ...options,
      // @ts-expect-error a local handler must not have a deadline
      bounds: { ...options.bounds, invocation: 100 },
    }),
  ).toThrow(RuntimeConfigurationError);
  expect(state.policy).toBe(0);
});

test("local frame rejects wire plans and skips preparation when constructed closed", async () => {
  const { options, candidate, lifetime, state } = frame();
  expect(() =>
    createLocalDebugRuntime({
      ...options,
      // @ts-expect-error a wire plan isn't local construction input
      plan: candidate,
    }),
  ).toThrow(RuntimeConfigurationError);
  expect(() =>
    createLocalDebugRuntime({
      ...options,
      // @ts-expect-error don't launder a wire envelope through local fields
      plan: { ...candidate, ...options.plan },
    }),
  ).toThrow(RuntimeConfigurationError);
  lifetime.cancel();
  const runtime = createLocalDebugRuntime(options);
  expect(await runtime.prepared).toEqual({ success: false, error: { code: "closed" } });
  expect(state.policy).toBe(0);
  expect(lifetime.subscriptions).toBe(0);
  await runtime.shutdown();
});

function revocationFixture(pending = true) {
  const { options, lifetime, state, clock } = frame();
  const afterCancel: LifecycleEvent[] = [];
  const pendingCleanup = deferred<{ success: true; data: undefined }>();
  const provider: Provider = { invoke: async () => ({ success: true, data: null }) };
  let context: ActivationContext | undefined;
  let cleanups = 0;
  const loader: LocalDebugOptions["loader"] = {
    async load() {
      state.loads++;
      return {
        success: true,
        data: {
          async activate(activation) {
            context = activation;
            activation.providers.register(capability, provider);
            const instance: ActivatedInstance = {
              async cleanup() {
                cleanups++;
                return pending ? pendingCleanup.promise : { success: true, data: undefined };
              },
            };
            activation.resources.own(instance);
            return { success: true, data: instance };
          },
        },
      };
    },
  };
  return { options, lifetime, state, clock, afterCancel, pendingCleanup, provider, activated: () => context, cleanups: () => cleanups, loader };
}

const revocationBoundaries: readonly RuntimeState[] = ["loading", "activating", "ready"];
const revocationOrigins = ["observer", "subscriber"];
for (const { boundary, origin } of revocationBoundaries.flatMap((boundary) => revocationOrigins.map((origin) => ({ boundary, origin })))) {
  test(`${origin} revocation at ${boundary} synchronously bars work and stale notifications`, async () => {
    const f = revocationFixture(boundary === "ready");
    const observed: RuntimeState[] = [];
    let reentered: ReturnType<LocalDebugRuntime["shutdown"]> | undefined;
    let duringRevocation: unknown;
    const runtime = createLocalDebugRuntime({
      ...f.options,
      loader: f.loader,
      observer: {
        observe(event) {
          if (f.lifetime.cancelled) f.afterCancel.push(event);
          if (event.kind !== "state-changed") return;
          if (event.snapshot.state === "stopped") reentered = runtime.shutdown();
          if (origin === "observer" && event.snapshot.state === boundary) revoke();
        },
      },
    });
    function revoke() {
      f.lifetime.cancel();
      const activation = f.activated();
      duringRevocation = {
        ...(activation && { cancelled: activation.cancellation.cancelled, registration: activation.providers.register(capability, f.provider) }),
        cleanups: f.cleanups(),
      };
    }
    runtime.onState(({ state }) => {
      if (origin === "subscriber" && state === boundary) revoke();
    });
    runtime.onState(({ state }) => observed.push(state));
    expect((await runtime.prepared).success).toBe(true);
    expect((await runtime.demand(capability, signal())).success).toBe(false);
    const closing = runtime.shutdown();
    expect(reentered).toBe(closing);
    expect(f.state.loads).toBe(boundary === "loading" ? 0 : 1);
    expect(f.activated() !== undefined).toBe(boundary === "ready");
    expect(duringRevocation).toEqual(
      boundary === "ready" ? { cancelled: true, registration: { success: false, error: { code: "closed-generation" } }, cleanups: 0 } : { cleanups: 0 },
    );
    expect(f.afterCancel.some((event) => event.kind === "provider-changed" && event.ready)).toBe(false);
    expect(observed).toEqual(["blocked", ...revocationBoundaries.slice(0, revocationBoundaries.indexOf(boundary)), "stopped"]);
    f.pendingCleanup.resolve({ success: true, data: undefined });
    expect((await closing).success).toBe(true);
    expect(f.cleanups()).toBe(boundary === "ready" ? 1 : 0);
    expect(f.clock.pending).toBe(0);
    expect(f.lifetime.subscriptions).toBe(0);
  });
}

test("abandonment whose stopped observer revokes the frame cannot recreate a generation", async () => {
  const { options, lifetime } = frame();
  const entered = deferred<void>();
  const caller = new TrackedSignal();
  let reentered: ReturnType<LocalDebugRuntime["shutdown"]> | undefined;
  const runtime = createLocalDebugRuntime({
    ...options,
    loader: {
      load: () => {
        entered.resolve();
        return new Promise(() => {});
      },
    },
  });
  runtime.onState(({ state }) => {
    if (state !== "stopped") return;
    lifetime.cancel();
    reentered = runtime.shutdown();
  });
  const observed: RuntimeState[] = [];
  runtime.onState(({ state }) => observed.push(state));
  expect((await runtime.prepared).success).toBe(true);
  const original = runtime.snapshots()[0]?.generation.generationId;
  const demand = runtime.demand(capability, caller);
  await entered.promise;
  caller.cancel();
  expect(await demand).toEqual({ success: false, error: { code: "cancelled" } });
  const closing = runtime.shutdown();
  expect(reentered).toBe(closing);
  expect((await closing).success).toBe(true);
  expect(runtime.snapshots()).toMatchObject([{ state: "stopped", generation: { generationId: original } }]);
  expect(observed).toEqual(["blocked", "loading", "stopped"]);
});

test("revoking a published provider closes admission immediately and bounds cleanup", async () => {
  const f = revocationFixture();
  const afterRevoke: string[] = [];
  let stateAfterCancel: string | undefined;
  const runtime = createLocalDebugRuntime({
    ...f.options,
    loader: f.loader,
    observer: {
      observe(event) {
        if (event.kind !== "provider-changed") return;
        if (f.lifetime.cancelled) afterRevoke.push(event.ready ? "published" : "withdrawn");
        if (!event.ready) return;
        f.lifetime.cancel();
        stateAfterCancel = runtime.snapshots()[0]?.state;
      },
    },
  });
  runtime.onState(({ state }) => {
    if (f.lifetime.cancelled) afterRevoke.push(state);
  });
  expect((await runtime.prepared).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(false);
  expect(stateAfterCancel).toBe("stopped");
  expect(afterRevoke).toEqual(["withdrawn", "stopped"]);
  expect(await runtime.demand(capability, signal())).toEqual({ success: false, error: { code: "closed" } });
  expect((await runtime.invoke(capability, "", request())).success).toBe(false);
  expect(f.cleanups()).toBe(1);
  expect(f.clock.pending).toBe(1);
  f.clock.advance(f.options.bounds.cleanup);
  expect(await runtime.shutdown()).toEqual({ success: false, error: { code: "cleanup-failed" } });
  f.pendingCleanup.resolve({ success: true, data: undefined });
  await flush();
  expect(f.cleanups()).toBe(1);
  expect(f.clock.pending).toBe(0);
});
