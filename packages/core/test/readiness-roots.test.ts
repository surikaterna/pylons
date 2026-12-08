import { expect, test } from "bun:test";
import type { Capability, Dependency, Disposable, Provider, Result } from "@pylons/contracts";
import type { HostCapability } from "../src/types.js";
import { capability, capabilityDependency, deferred, extension, harness, plan, pluginDependency, request, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };
const value: Result<string, never> = { success: true, data: "inert" };
const unavailable: Result<never, { code: "unavailable" }> = { success: false, error: { code: "unavailable" } };
const tuple = (capabilityId: string): Capability => ({ ...capability, capabilityId });
const security = tuple("security");
const shared = tuple("shared");
const leaseCapability = tuple("lease");
const marker = tuple("marker");
const inert: Provider = { invoke: async () => value };
const deadlines = { "already-expired": 0, "between-roots": 1, never: Infinity };

function leaseFixture() {
  const reads: boolean[] = [];
  let phase: "warmup" | "before-marker" | "after-marker" = "warmup";
  let expires = Infinity;
  // The host lease has its own clock, independent of runtime timers. The stable
  // marker between roots records the end of a lookup that consumes one logical tick.
  const now = () => (phase === "after-marker" ? 1 : 0);
  const ports: HostCapability[] = [
    {
      capability: leaseCapability,
      provider: inert,
      isReady() {
        const ready = now() < expires;
        reads.push(ready);
        return ready;
      },
    },
    {
      capability: marker,
      provider: inert,
      isReady() {
        if (phase === "before-marker") phase = "after-marker";
        return true;
      },
    },
  ];
  function scheduleExpiry(when: keyof typeof deadlines) {
    if (phase !== "warmup") return;
    expires = deadlines[when];
    phase = "before-marker";
  }
  return { ports, reads, scheduleExpiry };
}

function roots(disjoint = false, twoSecurityRoots = false) {
  const needShared = pluginDependency(shared.capabilityId);
  const node = (provided: Capability, dependencies: readonly Dependency[]) => ({
    id: provided.capabilityId,
    entries: [extension("entry", dependencies, [provided])],
  });
  const initial = plan([node(shared, [capabilityDependency(leaseCapability)]), node(security, disjoint ? [] : [needShared]), node(capability, [needShared])]);
  const entered = deferred<void>();
  const finish = deferred<typeof value>();
  const lease = leaseFixture();
  const registrations = new Map<string, Disposable>();
  const policy = { calls: 0, onEvaluate: () => {} };
  let calls = 0;
  const held: Provider = {
    invoke() {
      calls++;
      entered.resolve();
      return finish.promise;
    },
  };
  const h = harness(
    initial,
    {
      async activate(context) {
        const { pluginId } = context.generation.definition;
        const registration = context.providers.register(tuple(pluginId), pluginId === capability.capabilityId ? held : inert);
        if (!registration.success) throw new Error(registration.error.code);
        registrations.set(pluginId, registration.data);
        return { success: true, data: { cleanup: async () => ok } };
      },
      async policy() {
        policy.calls++;
        policy.onEvaluate();
        return { kind: "allow" };
      },
    },
    {
      securityStartupCapabilities: twoSecurityRoots ? [security, marker, capability] : [security, marker],
      hostCapabilities: lease.ports,
    },
  );
  return { ...h, initial, entered, finish, lease, policy, registrations, calls: () => calls };
}

async function warm(h: ReturnType<typeof roots>) {
  expect(await h.runtime.apply(h.initial)).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  expect(await h.runtime.startup()).toEqual(ok);
}

const settlementCases: { name: string; expiry: keyof typeof deadlines; result: typeof value | typeof unavailable; reads: boolean[] }[] = [
  { name: "stable", expiry: "never", result: value, reads: [true, true] },
  { name: "straddle", expiry: "between-roots", result: unavailable, reads: [true, false] },
  { name: "expired-before-first", expiry: "already-expired", result: unavailable, reads: [false] },
  { name: "disjoint", expiry: "between-roots", result: unavailable, reads: [false] },
];

test.each(settlementCases)("settlement samples the lease at each root: $name", async ({ name, expiry, result, reads }) => {
  const h = roots(name === "disjoint");
  try {
    await warm(h);
    const pending = h.runtime.invoke(capability, null, request());
    expect(await Promise.race([h.entered.promise.then(() => "entered"), pending])).toBe("entered");
    h.lease.reads.length = 0;
    h.lease.scheduleExpiry(expiry);
    h.finish.resolve(value);
    expect(await pending).toEqual(result);
    expect(h.lease.reads).toEqual(reads);
    expect(h.calls()).toBe(1);
  } finally {
    await h.runtime.shutdown();
  }
});

test("admission resamples each security root before starting policy", async () => {
  const h = roots(false, true);
  try {
    await warm(h);
    const calls = h.policy.calls;
    h.lease.reads.length = 0;
    h.lease.scheduleExpiry("between-roots");
    expect(await h.runtime.invoke(capability, null, request())).toEqual(unavailable);
    expect(h.lease.reads.slice(0, 3)).toEqual([true, true, false]);
    expect(h.policy.calls).toBe(calls);
    expect(h.calls()).toBe(0);
  } finally {
    await h.runtime.shutdown();
  }
});

test("warm startup resamples security routes without extra generation roots", async () => {
  const h = roots(false, true);
  try {
    await warm(h);
    h.lease.reads.length = 0;
    expect(await h.runtime.startup()).toEqual(ok);
    // Two warm demands and two security routes; the stable marker needs no descent.
    expect(h.lease.reads).toEqual([true, true, true, true]);
    h.lease.reads.length = 0;
    h.policy.onEvaluate = () => h.lease.scheduleExpiry("between-roots");
    expect(await h.runtime.startup()).toEqual({ success: false, error: { code: "blocked" } });
    expect(h.lease.reads).toEqual([true, true, true, false]);
  } finally {
    await h.runtime.shutdown();
  }
});

test("settlement still fences a disjoint security root withdrawn by the final caller read", async () => {
  const h = roots(true);
  try {
    await warm(h);
    let settling = false;
    const caller = {
      get cancelled() {
        if (settling) h.registrations.get(security.capabilityId)?.dispose();
        return false;
      },
      onCancel: signal().onCancel,
    };
    const pending = h.runtime.invoke(capability, null, request("test", caller));
    expect(await Promise.race([h.entered.promise.then(() => "entered"), pending])).toBe("entered");
    settling = true;
    h.finish.resolve(value);
    expect(await pending).toEqual(unavailable);
    expect(h.calls()).toBe(1);
  } finally {
    await h.runtime.shutdown();
  }
});
