import { expect, test } from "bun:test";
import type { AdmissionDecision, Result } from "@pylons/contracts";
import type { CoreFailure } from "../src/types.js";
import { capability, capabilityDependency, deferred, extension, flush, harness, plan, request, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };
const cancelled: Result<never, CoreFailure> = { success: false, error: { code: "cancelled" } };
const unavailable: Result<never, CoreFailure> = { success: false, error: { code: "unavailable" } };
const allow: AdmissionDecision = { kind: "allow" };
const denied: AdmissionDecision = { kind: "deny", code: "unauthorized" };
const lateDecisions: ("allow" | "deny" | "reject")[] = ["allow", "deny", "reject"];

test("a warm startup generation can recover live dependency readiness without reactivation", async () => {
  const hostCapability = { capabilityId: "host", contractVersion: "opaque" };
  const entry = { ...extension("entry", [capabilityDependency(hostCapability)]), activation: { kind: "startup" } } satisfies ReturnType<typeof extension>;
  const initial = plan([{ id: "base", entries: [entry] }]);
  let hostReady = true;
  let policyAvailable = true;
  const h = harness(
    initial,
    {
      async policy() {
        if (!policyAvailable) throw new Error("policy unavailable");
        return allow;
      },
    },
    {
      hostCapabilities: [{ capability: hostCapability, provider: { invoke: async () => ({ success: true, data: null }) }, isReady: () => hostReady }],
    },
  );
  expect(await h.runtime.apply(initial)).toEqual(ok);
  expect(await h.runtime.startup()).toEqual(ok);
  const incumbent = h.runtime.snapshots();
  hostReady = false;
  expect(h.runtime.snapshots()[0]?.state).toBe("blocked");
  expect(await h.runtime.demand(capability, signal())).toEqual(unavailable);
  expect((await h.runtime.startup()).success).toBe(false);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  hostReady = true;
  policyAvailable = false;
  expect(await h.runtime.demand(capability, signal())).toEqual(unavailable);
  expect((await h.runtime.startup()).success).toBe(false);
  policyAvailable = true;
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  expect(await h.runtime.startup()).toEqual(ok);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  expect(h.runtime.snapshots()).toEqual(incumbent);
  expect(h.counts()).toMatchObject({ loads: 1, activations: 1, cleanups: 0, calls: 1 });
  await h.runtime.shutdown();
});

test.each(lateDecisions)("warm demand cancels before late policy %s without affecting fresh demand", async (late) => {
  const entered = deferred<void>();
  const release = deferred<void>();
  let hold = false;
  const h = harness(plan(), {
    async policy() {
      if (!hold) return { kind: "allow" };
      hold = false;
      entered.resolve();
      await release.promise;
      if (late === "reject") throw new Error("late policy failure");
      return late === "deny" ? denied : allow;
    },
  });
  expect(await h.runtime.apply(plan())).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  const incumbent = h.runtime.snapshots();
  const caller = signal();
  const outcomes: Result<undefined, CoreFailure>[] = [];
  hold = true;
  const done = h.runtime.demand(capability, caller).then((result) => outcomes.push(result));
  await entered.promise;
  caller.cancel();
  await flush();
  try {
    expect(outcomes).toEqual([cancelled]);
    expect(h.clock.pending).toBe(0);
    expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  } finally {
    release.resolve();
    await done;
  }
  await flush();
  expect(outcomes).toEqual([cancelled]);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  expect(h.runtime.snapshots()).toEqual(incumbent);
  expect(h.counts()).toMatchObject({ loads: 1, activations: 1, cleanups: 0 });
  expect(h.diagnostics).toEqual([]);
  await h.runtime.shutdown();
});

test("revoked warm demand reports epoch loss even when its caller also cancels", async () => {
  const entered = deferred<void>();
  const release = deferred<void>();
  let hold = false;
  const h = harness(plan(), {
    async policy() {
      if (hold) {
        entered.resolve();
        await release.promise;
      }
      return { kind: "allow" };
    },
  });
  expect(await h.runtime.apply(plan())).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  hold = true;
  const caller = signal();
  const demand = h.runtime.demand(capability, caller);
  await entered.promise;
  const revoke = h.runtime.revoke();
  caller.cancel();
  expect(await demand).toEqual(unavailable);
  expect(await revoke).toEqual(ok);
  release.resolve();
  await h.runtime.shutdown();
});

test("warm demand checks caller cancellation after final host readiness sampling", async () => {
  const hostCapability = { capabilityId: "host", contractVersion: "opaque" };
  const initial = plan([{ id: "base", entries: [extension("entry", [capabilityDependency(hostCapability)])] }]);
  const caller = signal();
  let armed = false;
  let cancelOnRead = false;
  const h = harness(
    initial,
    {
      async policy() {
        cancelOnRead = armed;
        return { kind: "allow" };
      },
    },
    {
      hostCapabilities: [
        {
          capability: hostCapability,
          provider: { invoke: async () => ({ success: true, data: null }) },
          isReady() {
            if (cancelOnRead) caller.cancel();
            return true;
          },
        },
      ],
    },
  );
  expect(await h.runtime.apply(initial)).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  armed = true;
  expect(await h.runtime.demand(capability, caller)).toEqual(cancelled);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  await h.runtime.shutdown();
});

test("warm policy deny does not retire the generation if caller unsubscribe cancels first", async () => {
  const caller = signal();
  let deny = false;
  const h = harness(plan(), { policy: async () => (deny ? denied : allow) });
  expect(await h.runtime.apply(plan())).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  deny = true;
  expect(
    await h.runtime.demand(capability, {
      get cancelled() {
        return caller.cancelled;
      },
      onCancel(listener) {
        const handle = caller.onCancel(listener);
        return {
          dispose() {
            handle.dispose();
            caller.cancel();
          },
        };
      },
    }),
  ).toEqual(cancelled);
  deny = false;
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  expect(h.diagnostics).toEqual([]);
  expect(h.counts()).toMatchObject({ cleanups: 0 });
  await h.runtime.shutdown();
});
