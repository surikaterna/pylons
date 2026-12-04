import { expect, test } from "bun:test";
import type { ActivatedInstance, Cancellation, LifecycleEvent, PluginFactory, RuntimeState } from "@pylons/contracts";
import { capability, deferred, flush, harness, request, signal } from "./fixtures.js";

const boundaries: RuntimeState[] = ["loading", "activating", "ready"];
const origins: readonly ("observer" | "subscriber")[] = ["observer", "subscriber"];

for (const origin of origins) {
  test.each(boundaries)(`${origin} revoke at %s bars the next boundary synchronously`, async (boundary) => {
    let fence = () => {};
    const lifecycle: LifecycleEvent[] = [];
    const later: RuntimeState[] = [];
    const h = harness(
      undefined,
      {},
      {
        observer: {
          observe(event) {
            lifecycle.push(event);
            if (origin === "observer" && event.kind === "state-changed" && event.snapshot.state === boundary) fence();
          },
        },
      },
    );
    const { runtime } = h;
    let revoking: ReturnType<typeof runtime.revoke> | undefined;
    let during: unknown;
    fence = () => {
      revoking = runtime.revoke();
      during = [runtime.snapshots()[0]?.state, runtime.metadata()];
    };
    runtime.onState(({ state }) => {
      if (origin === "subscriber" && state === boundary) fence();
    });
    runtime.onState(({ state }) => later.push(state));
    expect((await runtime.refresh()).success).toBe(true);
    expect((await runtime.demand(capability, signal())).success).toBe(false);
    expect(during).toEqual(["denied", []]);
    expect(revoking).toBe(runtime.revoke());
    expect((await revoking)?.success).toBe(true);
    expect(h.counts()).toMatchObject({ loads: boundary === "loading" ? 0 : 1, activations: boundary === "ready" ? 1 : 0, calls: 0 });
    expect(later).toEqual(["blocked", ...boundaries.slice(0, boundaries.indexOf(boundary)), "denied"]);
    expect(lifecycle.filter((event) => event.kind === "provider-changed")).toEqual([]);
    expect((await runtime.invoke(capability, null, request())).success).toBe(false);
    expect(h.counts().authorizations).toBe(0);
    await runtime.shutdown();
  });
}

test("clock advancement does not withdraw readiness, but revoke requires fresh activation and still checks call authority", async () => {
  const { runtime, clock, counts, deny } = harness();
  expect((await runtime.refresh()).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  const first = runtime.snapshots()[0]?.generation.generationId;
  expect(clock.pending).toBe(0);
  clock.advance(86_400_000);
  expect((await runtime.invoke(capability, null, request())).success).toBe(true);
  expect(runtime.snapshots()[0]?.generation.generationId).toBe(first);
  expect((await runtime.revoke()).success).toBe(true);
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  expect((await runtime.refresh()).success).toBe(true);
  expect(runtime.snapshots()[0]?.generation.generationId).not.toBe(first);
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  deny();
  expect(await runtime.invoke(capability, null, request())).toEqual({ success: false, error: { code: "denied" } });
  expect(counts()).toMatchObject({ loads: 2, activations: 2, cleanups: 1, calls: 1, authorizations: 2 });
  await runtime.shutdown();
});

test.each(["load", "activate"])("revoke cancels an entered %s and disposes any late instance exactly once", async (phase) => {
  const entered = deferred<Cancellation>();
  const load = deferred<PluginFactory>();
  const activation = deferred<ActivatedInstance>();
  let activations = 0;
  let cleanups = 0;
  const factory: PluginFactory = {
    async activate({ cancellation }) {
      activations++;
      entered.resolve(cancellation);
      return { success: true, data: await activation.promise };
    },
  };
  const { runtime, clock } = harness(
    undefined,
    {},
    {
      loader: {
        async load({ cancellation }) {
          if (phase === "load") entered.resolve(cancellation);
          return { success: true, data: phase === "load" ? await load.promise : factory };
        },
      },
    },
  );
  expect((await runtime.refresh()).success).toBe(true);
  const demand = runtime.demand(capability, signal());
  const cancellation = await entered.promise;
  const revoking = runtime.revoke();
  expect(cancellation.cancelled).toBe(true);
  expect((await revoking).success).toBe(true);
  load.resolve(factory);
  activation.resolve({
    async cleanup() {
      cleanups++;
      return { success: true, data: undefined };
    },
  });
  expect((await demand).success).toBe(false);
  await flush();
  expect(activations).toBe(phase === "load" ? 0 : 1);
  expect(cleanups).toBe(phase === "load" ? 0 : 1);
  expect(runtime.snapshots()[0]?.state).toBe("denied");
  expect(clock.pending).toBe(0);
  await runtime.shutdown();
});
