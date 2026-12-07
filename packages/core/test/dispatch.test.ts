import { expect, test } from "bun:test";
import type { AdmissionDecision, InvocationContext, Provider } from "@pylons/contracts";
import { capability, deferred, harness, plan, signal, TestClock } from "./fixtures.js";
import { invocationHarness, TrackedSignal } from "./invocation-cancellation-fixtures.js";

test("dispatch forwards only linked cancellation and an optional opaque handle in a fresh shallow frozen envelope", async () => {
  const calls: InvocationContext[] = [];
  let effects = 0;
  const fixture = invocationHarness({
    async invoke(input, context) {
      calls.push(context);
      if (input === "deny") return { success: false, error: { code: "denied" } };
      return { success: true, data: ++effects };
    },
  });
  expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
  expect((await fixture.runtime.startup()).success).toBe(true);
  const cancellation = new TrackedSignal();
  const hostContext = { traceId: "test" };
  const request = {
    cancellation,
    hostContext,
    get principal(): never {
      throw new Error("Unrelated caller properties must not be read");
    },
    [Symbol("private")]: "not forwarded",
  };
  expect(await fixture.runtime.invoke(capability, "deny", request)).toEqual({ success: false, error: { code: "denied" } });
  expect(effects).toBe(0);
  expect(await fixture.runtime.invoke(capability, null, request)).toEqual({ success: true, data: 1 });
  const [first, second] = calls;
  expect(first).not.toBe(second);
  expect(first?.cancellation).not.toBe(second?.cancellation);
  for (const context of calls) {
    expect(Reflect.ownKeys(context)).toEqual(["cancellation", "hostContext"]);
    expect(context.hostContext).toBe(hostContext);
    expect(context.cancellation).not.toBe(cancellation);
    expect(Object.isFrozen(context)).toBe(true);
  }
  expect(Object.isFrozen(hostContext)).toBe(false);
  expect(cancellation.subscriptions).toBe(0);
  expect(fixture.clock.pending).toBe(0);
  await fixture.runtime.shutdown();
});

test.each<"cancel" | "timeout">(["cancel", "timeout"])("%s during held artifact admission drains timers without provider entry", async (action) => {
  const entered = deferred<void>();
  const decision = deferred<AdmissionDecision>();
  const caller = new TrackedSignal();
  let hold = false;
  const fixture = harness(undefined, {
    async policy() {
      if (!hold) return { kind: "allow" };
      entered.resolve();
      return decision.promise;
    },
  });
  expect((await fixture.runtime.apply(plan())).success).toBe(true);
  expect((await fixture.runtime.demand(capability, signal())).success).toBe(true);
  hold = true;
  const pending = fixture.runtime.invoke(capability, null, { cancellation: caller });
  await entered.promise;
  expect(fixture.clock.pending).toBe(1);
  if (action === "cancel") caller.cancel();
  else fixture.clock.advance(100);
  expect(await pending).toEqual({ success: false, error: { code: action === "cancel" ? "cancelled" : "unavailable" } });
  expect(fixture.counts().calls).toBe(0);
  expect(fixture.clock.pending).toBe(0);
  expect(caller.subscriptions).toBe(0);
  hold = false;
  decision.resolve({ kind: "allow" });
  expect((await fixture.runtime.invoke(capability, null, { cancellation: signal() })).success).toBe(true);
  expect(fixture.counts().calls).toBe(1);
  await fixture.runtime.shutdown();
});

test.each(["ready", "invalidated"])("dispatch keeps the entry capability through held admission and a %s result fence", async (state) => {
  const entered = deferred<void>();
  const decision = deferred<AdmissionDecision>();
  const original = { capabilityId: "original", contractVersion: "v1" };
  const alternate = { capabilityId: "alternate", contractVersion: "v2" };
  const target = { ...original };
  const calls: string[] = [];
  let hold = false;
  let ready = true;
  const fixture = harness(
    undefined,
    {
      async policy() {
        if (!hold) return { kind: "allow" };
        entered.resolve();
        return decision.promise;
      },
    },
    {
      securityStartupCapabilities: [capability],
      hostCapabilities: [original, alternate].map((hostTarget) => ({
        capability: hostTarget,
        isReady: () => hostTarget === alternate || ready,
        provider: {
          async invoke() {
            calls.push(hostTarget.capabilityId);
            if (hostTarget === original) ready = state === "ready";
            return { success: true, data: hostTarget.capabilityId };
          },
        },
      })),
    },
  );
  expect((await fixture.runtime.apply(plan())).success).toBe(true);
  expect((await fixture.runtime.demand(capability, signal())).success).toBe(true);
  hold = true;
  const pending = fixture.runtime.invoke(target, null, { cancellation: signal() });
  await entered.promise;
  Object.assign(target, alternate);
  decision.resolve({ kind: "allow" });
  expect(await pending).toEqual(state === "ready" ? { success: true, data: "original" } : { success: false, error: { code: "unavailable" } });
  expect(calls).toEqual(["original"]);
  await fixture.runtime.shutdown();
});

const unavailable: { success: false; error: { code: "unavailable" } } = { success: false, error: { code: "unavailable" } };
const success: { success: true; data: string } = { success: true, data: "original" };

test.each(["unchanged", "switched", "ambiguous", "shared-provider"])("dispatch binds a host port through admission: %s", async (state) => {
  const entered = deferred<void>();
  const decision = deferred<AdmissionDecision>();
  const target = { capabilityId: "host", contractVersion: "v1" };
  const calls: string[] = [];
  let hold = false;
  const ready = [true, false];
  const provider = (name: string): Provider => ({
    async invoke() {
      calls.push(name);
      return success;
    },
  });
  const original = provider("original");
  const fixture = harness(
    undefined,
    {
      async policy() {
        if (!hold) return { kind: "allow" };
        entered.resolve();
        return decision.promise;
      },
    },
    {
      securityStartupCapabilities: [capability],
      hostCapabilities: [original, state === "shared-provider" ? original : provider("alternate")].map((provider, i) => ({
        capability: target,
        isReady: () => ready[i] === true,
        provider,
      })),
    },
  );
  expect((await fixture.runtime.apply(plan())).success).toBe(true);
  expect((await fixture.runtime.demand(capability, signal())).success).toBe(true);
  hold = true;
  const pending = fixture.runtime.invoke(target, null, { cancellation: signal() });
  await entered.promise;
  ready[0] = state === "unchanged" || state === "ambiguous";
  ready[1] = state !== "unchanged";
  decision.resolve({ kind: "allow" });
  expect(await pending).toEqual(state === "unchanged" ? success : unavailable);
  expect(calls).toEqual(state === "unchanged" ? ["original"] : []);
  await fixture.runtime.shutdown();
});

test.each(["unchanged", "switched", "ambiguous"])("dispatch rechecks the original host port at result acceptance: %s", async (state) => {
  const entered = deferred<void>();
  const result = deferred<typeof success>();
  const ready = [true, false];
  let calls = 0;
  const provider: Provider = {
    async invoke() {
      ++calls;
      entered.resolve();
      return result.promise;
    },
  };
  const fixture = harness(plan([]), {}, { hostCapabilities: ready.map((_, i) => ({ capability, provider, isReady: () => ready[i] === true })) });
  expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
  const pending = fixture.runtime.invoke(capability, null, { cancellation: signal() });
  await entered.promise;
  ready[0] = state !== "switched";
  ready[1] = state !== "unchanged";
  result.resolve(success);
  expect(await pending).toEqual(state === "unchanged" ? success : unavailable);
  expect(calls).toBe(1);
  await fixture.runtime.shutdown();
});

test("dispatch does not enter a switched port after the watchdog's scheduling callback", async () => {
  let selected = 0;
  let arm = false;
  const clock = new (class extends TestClock {
    override schedule(delay: number, callback: () => void) {
      if (arm) selected = 1;
      return super.schedule(delay, callback);
    }
  })();
  let calls = 0;
  const provider: Provider = {
    async invoke() {
      ++calls;
      return success;
    },
  };
  const fixture = harness(
    plan([]),
    {},
    {
      clock,
      hostCapabilities: [0, 1].map((i) => ({ capability, provider, isReady: () => i === selected })),
    },
  );
  expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
  arm = true;
  expect(await fixture.runtime.invoke(capability, null, { cancellation: signal() })).toEqual(unavailable);
  expect(calls).toBe(0);
  expect(clock.pending).toBe(0);
  await fixture.runtime.shutdown();
});

test("security readiness lost while arming the watchdog prevents dispatch", async () => {
  const security = { capabilityId: "security", contractVersion: "opaque" };
  let ready = true;
  let arm = false;
  let calls = 0;
  const clock = new (class extends TestClock {
    override schedule(delay: number, callback: () => void) {
      if (arm) ready = false;
      return super.schedule(delay, callback);
    }
  })();
  const hostProvider: Provider = {
    async invoke() {
      return { success: true, data: ++calls };
    },
  };
  const fixture = harness(
    plan([]),
    {},
    {
      clock,
      hostCapabilities: [
        { capability, provider: hostProvider, isReady: () => true },
        { capability: security, provider: hostProvider, isReady: () => ready },
      ],
      securityStartupCapabilities: [security],
    },
  );
  expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
  // The target uses a host provider; no artifact admission timer runs for this call.
  arm = true;
  expect(await fixture.runtime.invoke(capability, null, { cancellation: signal() })).toEqual({ success: false, error: { code: "unavailable" } });
  expect(calls).toBe(0);
  expect(clock.pending).toBe(0);
  await fixture.runtime.shutdown();
});
