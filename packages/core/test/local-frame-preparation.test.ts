import { expect, test } from "bun:test";
import type { AdmissionDecision, LifecycleEvent } from "@pylons/contracts";
import { createLocalDebugRuntime, type LocalDebugOptions, type LocalDebugRuntime } from "../src/local-debug.js";
import { createVersionOwnership } from "../src/versionownership.js";
import { deferred, flush, plan, TestClock } from "./fixtures.js";
import { TrackedSignal } from "./invocation-cancellation-fixtures.js";

function frameOptions(lifetime = new TrackedSignal()) {
  const clock = new TestClock();
  const events: LifecycleEvent[] = [];
  const entered = deferred<void>();
  const decision = deferred<AdmissionDecision>();
  let evaluations = 0;
  const options: LocalDebugOptions = {
    lifetime,
    clock,
    plan: { revision: "fixed", plugins: plan([{ id: "local" }]).definitions.map((definition) => ({ definition, bindings: [], values: {} })) },
    context: { authorizationId: "verified" },
    host: "browser",
    hostContractVersion: "opaque",
    bounds: { policy: 10, load: 20, activation: 30, replacement: 40, cleanup: 50 },
    supportedContributionKinds: [],
    hostCapabilities: [],
    securityStartupCapabilities: [],
    versionOwnership: createVersionOwnership(),
    observer: { observe: (event) => events.push(event) },
    diagnostics: { write() {} },
    loader: {
      async load() {
        throw new Error("unexpected local load");
      },
    },
    policy: {
      evaluate() {
        evaluations++;
        entered.resolve();
        return decision.promise;
      },
    },
  };
  return { options, lifetime, clock, events, entered, decision, evaluations: () => evaluations };
}

test("cancellation during lifetime registration disposes the late-returned subscription", async () => {
  const f = frameOptions();
  let disposals = 0;
  let cancelled = false;
  const runtime = createLocalDebugRuntime({
    ...f.options,
    lifetime: {
      get cancelled() {
        return cancelled;
      },
      onCancel(listener) {
        cancelled = true;
        listener();
        return {
          dispose: () => {
            disposals++;
          },
        };
      },
    },
  });
  expect(disposals).toBe(1);
  expect(await runtime.prepared).toEqual({ success: false, error: { code: "closed" } });
  expect(await runtime.shutdown()).toEqual({ success: true, data: undefined });
  expect(f.evaluations()).toBe(0);
  expect(f.events).toEqual([]);
  expect(f.clock.pending).toBe(0);
});

test("synchronous close skips preparation and reentrant lifetime disposal joins it", async () => {
  let reentered: ReturnType<LocalDebugRuntime["shutdown"]> | undefined;
  const lifetime = new TrackedSignal(() => {
    reentered = runtime.shutdown();
    throw new Error("disposal-failure");
  });
  const f = frameOptions(lifetime);
  const runtime = createLocalDebugRuntime(f.options);
  expect(lifetime.subscriptions).toBe(1);
  expect(runtime).not.toHaveProperty("apply");
  expect(runtime).not.toHaveProperty("refresh");
  const closing = runtime.shutdown();
  expect(reentered).toBe(closing);
  expect(runtime.shutdown()).toBe(closing);
  expect(await runtime.prepared).toEqual({ success: false, error: { code: "closed" } });
  expect(await closing).toEqual({ success: true, data: undefined });
  expect(f.evaluations()).toBe(0);
  expect(lifetime.subscriptions).toBe(0);
  expect(f.events).toEqual([]);
  expect(f.clock.pending).toBe(0);
});

const fences: readonly ("lifetime" | "shutdown" | "revoke")[] = ["lifetime", "shutdown", "revoke"];
for (const fence of fences) {
  test(`${fence} settles a held preparation and ignores a late allow`, async () => {
    const f = frameOptions();
    const runtime = createLocalDebugRuntime(f.options);
    const receipt = runtime.prepared;
    await f.entered.promise;
    expect(f.lifetime.subscriptions).toBe(1);
    expect(f.clock.pending).toBe(1);
    expect(runtime.metadata()).toEqual([]);
    if (fence === "lifetime") f.lifetime.cancel();
    const retiring = fence === "revoke" ? runtime.revoke() : runtime.shutdown();
    expect(await receipt).toEqual({ success: false, error: { code: fence === "revoke" ? "cancelled" : "closed" } });
    expect(await retiring).toEqual({ success: true, data: undefined });
    expect(runtime.prepared).toBe(receipt);
    f.decision.resolve({ kind: "allow" });
    await flush();
    expect(runtime.snapshots()).toEqual([]);
    expect(runtime.metadata()).toEqual([]);
    expect(f.events).toEqual([]);
    expect(f.clock.pending).toBe(0);
    await runtime.shutdown();
    expect(f.lifetime.subscriptions).toBe(0);
  });
}

test("policy timeout settles the one receipt without a retry", async () => {
  const f = frameOptions();
  const runtime = createLocalDebugRuntime(f.options);
  const receipt = runtime.prepared;
  await f.entered.promise;
  f.clock.advance(f.options.bounds.policy);
  expect(await receipt).toEqual({ success: false, error: { code: "timeout" } });
  f.decision.resolve({ kind: "allow" });
  await flush();
  expect(runtime.prepared).toBe(receipt);
  expect(f.evaluations()).toBe(1);
  expect(runtime.metadata()).toEqual([]);
  expect(f.events).toEqual([]);
  await runtime.shutdown();
  expect(f.clock.pending).toBe(0);
  expect(f.lifetime.subscriptions).toBe(0);
});

test("rejected policy yields an unavailable receipt without publishing", async () => {
  const f = frameOptions();
  const runtime = createLocalDebugRuntime({
    ...f.options,
    policy: {
      async evaluate() {
        throw new Error("private-policy-failure");
      },
    },
  });
  expect(await runtime.prepared).toEqual({ success: false, error: { code: "unavailable" } });
  expect(f.events).toEqual([]);
  expect(runtime.metadata()).toEqual([]);
  await runtime.shutdown();
  expect(f.clock.pending).toBe(0);
  expect(f.lifetime.subscriptions).toBe(0);
});
