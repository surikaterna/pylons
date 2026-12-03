import { expect, test } from "bun:test";
import type { Cancellation } from "@pylons/contracts";
import { capability, deferred, harness, plan, request, signal } from "./fixtures.js";

function renewedPlan() {
  const initial = plan();
  return { ...initial, inventory: { ...initial.inventory, validity: { freshUntil: 2000, authorizedUntil: 3000 } } };
}

async function holdInvocation() {
  const entered = deferred<Cancellation>();
  const release = deferred<void>();
  let calls = 0;
  let cleanups = 0;
  const h = harness(plan(), {
    async activate(context) {
      context.providers.register(capability, {
        async invoke(_input, context) {
          if (++calls === 1) {
            entered.resolve(context.cancellation);
            await release.promise;
            return { success: true, data: "held" };
          }
          return { success: true, data: "fresh" };
        },
      });
      return {
        success: true,
        data: {
          async cleanup() {
            cleanups++;
            return { success: true, data: undefined };
          },
        },
      };
    },
  });
  h.clock.time = 999;
  expect((await h.runtime.refresh()).success).toBe(true);
  expect((await h.runtime.demand(capability, signal())).success).toBe(true);
  const outcome = h.runtime.invoke(capability, null, request());
  return { ...h, outcome, cancellation: await entered.promise, release, calls: () => calls, cleanups: () => cleanups };
}

test.each([true, false])("same-revision renewal with prior grant expired=%s and suspended timers", async (expired) => {
  const h = await holdInvocation();
  try {
    const before = h.runtime.snapshots()[0]?.generation.generationId;
    if (expired) h.clock.time = 1000;
    h.setPlan(renewedPlan());
    expect((await h.runtime.refresh()).success).toBe(true);
    expect(h.runtime.snapshots()[0]?.generation.generationId === before).toBe(!expired);
    expect(h.cancellation.cancelled).toBe(expired);
    expect(h.cleanups()).toBe(expired ? 1 : 0);
    expect(h.calls()).toBe(1);
    h.release.resolve();
    expect((await h.outcome).success).toBe(!expired);
    if (expired) {
      expect(h.counts().activations).toBe(1);
      expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
      expect((await h.runtime.demand(capability, signal())).success).toBe(true);
      expect(await h.runtime.invoke(capability, null, request())).toEqual({ success: true, data: "fresh" });
      expect(h.counts().activations).toBe(2);
      expect(h.calls()).toBe(2);
    }
    // At the old cutoff only the new timer should govern the published plan.
    h.clock.advance(expired ? 0 : 1);
    expect(h.runtime.metadata()).toHaveLength(1);
    h.clock.advance(1000);
    expect(h.runtime.snapshots()[0]?.failureCode).toBe("expired");
  } finally {
    h.release.resolve();
    await h.runtime.shutdown();
  }
});

test.each(["supersede", "expire"])("expiry callbacks may %s the renewal before publication", async (mode) => {
  const h = await holdInvocation();
  try {
    const before = h.runtime.snapshots()[0]?.generation.generationId;
    let newer: ReturnType<typeof h.runtime.refresh> | undefined;
    h.cancellation.onCancel(() => {
      if (mode === "expire") h.clock.time = 2000;
      else {
        h.setPlan(plan());
        newer = h.runtime.refresh();
      }
    });
    h.clock.time = 1000;
    h.setPlan(renewedPlan());
    expect(await h.runtime.refresh()).toEqual({ success: false, error: { code: mode === "expire" ? "cancelled" : "invalid-plan" } });
    if (mode === "supersede") expect(await newer).toEqual({ success: false, error: { code: "invalid-plan" } });
    expect(h.runtime.snapshots()[0]?.generation.generationId).toBe(before);
    expect(h.runtime.snapshots()[0]?.failureCode).toBe("expired");
    expect(h.runtime.metadata()).toHaveLength(0);
    h.release.resolve();
    expect((await h.outcome).success).toBe(false);
    expect(h.calls()).toBe(1);
    h.clock.advance(0);
    expect(h.clock.pending).toBe(0);
  } finally {
    h.release.resolve();
    await h.runtime.shutdown();
  }
});
