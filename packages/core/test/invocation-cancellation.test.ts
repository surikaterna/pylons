import { expect, test } from "bun:test";
import type { InvocationFailure, JsonValue, Result } from "@pylons/contracts";
import { capability, extension, flush, harness, plan, request, signal, TestClock } from "./fixtures.js";
import { countedProvider, invocationHarness, pendingOperation, providerActivation, TrackedSignal } from "./invocation-cancellation-fixtures.js";

type Outcome = Result<JsonValue, InvocationFailure>;
const cancelled: Outcome = { success: false, error: { code: "cancelled" } };
const successful: Outcome = { success: true, data: "completed" };

for (const reject of [false, true]) {
  test(`watchdog survives throwing unsubscribe, reentrant shutdown and late ${reject ? "rejection" : "success"}`, async () => {
    const clock = new TestClock();
    const work = pendingOperation<Outcome>(clock);
    const fixture = invocationHarness({ invoke: (_input, context) => work.start(context) }, clock);
    let releases = 0;
    const caller = new TrackedSignal(() => {
      releases++;
      void fixture.runtime.shutdown();
      throw new Error("host unsubscribe failed");
    });
    expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
    expect((await fixture.runtime.startup()).success).toBe(true);
    const pending = fixture.runtime.invoke(capability, null, request("alice", caller));
    await work.entered;
    expect(() => clock.advance(100)).not.toThrow();
    const failure: Outcome = { success: false, error: { code: "provider-failed" } };
    expect(await Promise.race([pending, flush()])).toEqual(failure);
    expect(work.state()).toEqual({ active: true, cancellations: 1, cancelled: true });
    expect(caller.subscriptions).toBe(0);
    expect(caller.cancelled).toBe(false);
    if (reject) work.fail();
    else work.finish(successful);
    await fixture.runtime.shutdown();
    await flush();
    expect(await pending).toEqual(failure);
    expect(releases).toBe(1);
    expect(clock.pending).toBe(0);
  });
}

for (const cancel of [false, true]) {
  test(`throwing caller unsubscribe does not reject a ${cancel ? "cancelled" : "successful"} invocation`, async () => {
    const clock = new TestClock();
    const work = pendingOperation<Outcome>(clock, cancelled);
    const fixture = invocationHarness({ invoke: (_input, context) => work.start(context) }, clock);
    const caller = new TrackedSignal(() => {
      throw new Error("host unsubscribe failed");
    });
    expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
    expect((await fixture.runtime.startup()).success).toBe(true);
    const pending = fixture.runtime.invoke(capability, null, request("alice", caller));
    await work.entered;
    if (cancel) expect(() => caller.cancel()).not.toThrow();
    else work.finish(successful);
    expect(await Promise.race([pending, flush()])).toEqual(cancel ? cancelled : successful);
    expect(work.state()).toEqual({ active: false, cancellations: Number(cancel), cancelled: cancel });
    expect(caller.subscriptions).toBe(0);
    await fixture.runtime.shutdown();
    expect(clock.pending).toBe(0);
  });
}

const laterActions: readonly ("caller" | "shutdown")[] = ["caller", "shutdown"];
for (const later of laterActions) {
  test(`provider deadline cancels cooperative work before result and later ${later}`, async () => {
    const clock = new TestClock();
    const work = pendingOperation<Outcome>(clock, cancelled);
    const caller = new TrackedSignal();
    const fixture = invocationHarness({ invoke: (_input, context) => work.start(context) }, clock);
    expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
    expect((await fixture.runtime.startup()).success).toBe(true);
    const pending = fixture.runtime.invoke(capability, null, request("alice", caller));
    await work.entered;
    expect(work.state().active).toBe(true);
    clock.advance(100);
    expect(work.state()).toEqual({ active: false, cancellations: 1, cancelled: true });
    expect(caller.cancelled).toBe(false);
    expect(caller.subscriptions).toBe(0);
    expect(await pending).toEqual({ success: false, error: { code: "provider-failed" } });
    expect(clock.pending).toBe(0);
    if (later === "caller") caller.cancel();
    await fixture.runtime.shutdown();
    expect(work.state().cancellations).toBe(1);
    expect(clock.pending).toBe(0);
  });
}

test("timeout classification is latched before synchronous cancellation reentry", async () => {
  const clock = new TestClock();
  const caller = new TrackedSignal();
  let shutdown = () => {};
  const work = pendingOperation<Outcome>(clock, cancelled, () => {
    caller.cancel();
    shutdown();
  });
  const fixture = invocationHarness({ invoke: (_input, context) => work.start(context) }, clock);
  shutdown = () => {
    void fixture.runtime.shutdown();
  };
  expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
  expect((await fixture.runtime.startup()).success).toBe(true);
  const pending = fixture.runtime.invoke(capability, null, request("alice", caller));
  await work.entered;
  clock.advance(100);
  expect(await pending).toEqual({ success: false, error: { code: "provider-failed" } });
  expect(work.state()).toEqual({ active: false, cancellations: 1, cancelled: true });
  expect(caller.subscriptions).toBe(0);
  expect(clock.pending).toBe(0);
});

for (const result of [
  successful,
  { success: false, error: { code: "invalid-input" } },
  { success: false, error: { code: "denied" } },
] satisfies readonly Outcome[]) {
  test(`settled ${result.success ? "success" : "typed provider failure"} has no spurious cancellation`, async () => {
    const clock = new TestClock();
    const caller = new TrackedSignal();
    const work = pendingOperation<Outcome>(clock, cancelled);
    const fixture = invocationHarness({ invoke: (_input, context) => work.start(context) }, clock);
    expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
    expect((await fixture.runtime.startup()).success).toBe(true);
    const pending = fixture.runtime.invoke(capability, null, request("alice", caller));
    await work.entered;
    work.finish(result);
    expect(await pending).toEqual(result);
    caller.cancel();
    await fixture.runtime.shutdown();
    expect(work.state()).toEqual({ active: false, cancellations: 0, cancelled: false });
    expect(caller.subscriptions).toBe(0);
    expect(clock.pending).toBe(0);
  });
}

test("settled provider rejection is not reclassified or spuriously cancelled", async () => {
  const clock = new TestClock();
  const work = pendingOperation<Outcome>(clock);
  const caller = new TrackedSignal();
  const fixture = invocationHarness({ invoke: (_input, context) => work.start(context) }, clock);
  expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
  expect((await fixture.runtime.startup()).success).toBe(true);
  const pending = fixture.runtime.invoke(capability, null, request("alice", caller));
  await work.entered;
  work.fail();
  expect(await pending).toEqual({ success: false, error: { code: "provider-failed" } });
  await fixture.runtime.shutdown();
  expect(work.state()).toEqual({ active: false, cancellations: 0, cancelled: false });
  expect(caller.subscriptions).toBe(0);
  expect(clock.pending).toBe(0);
});

test("one request timeout leaves concurrent call and shared generation usable", async () => {
  const clock = new TestClock();
  const slow = pendingOperation<Outcome>(clock, cancelled);
  const survivor = pendingOperation<Outcome>(clock, cancelled);
  const firstCaller = new TrackedSignal();
  const secondCaller = new TrackedSignal();
  const fixture = invocationHarness({ invoke: (input, context) => (input === "slow" ? slow.start(context) : survivor.start(context)) }, clock);
  expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
  expect((await fixture.runtime.startup()).success).toBe(true);
  const first = fixture.runtime.invoke(capability, "slow", request("alice", firstCaller));
  await slow.entered;
  clock.advance(50);
  const second = fixture.runtime.invoke(capability, "survivor", request("bob", secondCaller));
  await survivor.entered;
  clock.advance(50);
  expect(await first).toEqual({ success: false, error: { code: "provider-failed" } });
  expect(slow.state().cancelled).toBe(true);
  expect(survivor.state()).toEqual({ active: true, cancellations: 0, cancelled: false });
  expect(secondCaller.subscriptions).toBe(1);
  survivor.finish(successful);
  expect(await second).toEqual(successful);
  expect((await fixture.runtime.startup()).success).toBe(true);
  await fixture.runtime.shutdown();
  expect(firstCaller.subscriptions + secondCaller.subscriptions).toBe(0);
  expect(clock.pending).toBe(0);
});

const earlierActions: readonly ("caller" | "shutdown" | "revocation")[] = ["caller", "shutdown", "revocation"];
for (const earlier of earlierActions) {
  test(`earlier ${earlier} retains cancellation and readiness semantics`, async () => {
    const clock = new TestClock();
    const work = pendingOperation<Outcome>(clock, cancelled);
    const caller = new TrackedSignal();
    const fixture = invocationHarness({ invoke: (_input, context) => work.start(context) }, clock);
    const { runtime } = fixture;
    expect((await runtime.apply(plan([]))).success).toBe(true);
    expect((await runtime.startup()).success).toBe(true);
    const pending = runtime.invoke(capability, null, request("alice", caller));
    await work.entered;
    if (earlier === "caller") caller.cancel();
    else if (earlier === "shutdown") await runtime.shutdown();
    else await runtime.revoke();
    expect(work.state()).toEqual({ active: false, cancellations: 1, cancelled: true });
    expect(await pending).toEqual({ success: false, error: { code: earlier === "caller" ? "cancelled" : "unavailable" } });
    if (earlier === "revocation") expect((await runtime.startup()).success).toBe(false);
    await runtime.shutdown();
    expect(caller.subscriptions).toBe(0);
    expect(clock.pending).toBe(0);
  });
}

const settlements: readonly ("resolve" | "reject")[] = ["resolve", "reject"];
for (const settlement of settlements) {
  test(`noncooperative late ${settlement} cannot change a latched invocation timeout`, async () => {
    const clock = new TestClock();
    const work = pendingOperation<Outcome>(clock);
    const caller = new TrackedSignal();
    const fixture = invocationHarness({ invoke: (_input, context) => work.start(context) }, clock);
    expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
    expect((await fixture.runtime.startup()).success).toBe(true);
    const pending = fixture.runtime.invoke(capability, null, request("alice", caller));
    await work.entered;
    clock.advance(100);
    const result = await pending;
    expect(result).toEqual({ success: false, error: { code: "provider-failed" } });
    expect(work.state()).toEqual({ active: true, cancellations: 1, cancelled: true });
    expect(caller.subscriptions).toBe(0);
    if (settlement === "resolve") work.finish(successful);
    else work.fail();
    await flush();
    expect(await pending).toEqual(result);
    await fixture.runtime.shutdown();
    expect(clock.pending).toBe(0);
  });
}

test("already cancelled caller does not enter provider", async () => {
  const counted = countedProvider(successful);
  const clock = new TestClock();
  const fixture = invocationHarness(counted.provider, clock);
  expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
  expect((await fixture.runtime.startup()).success).toBe(true);
  const caller = new TrackedSignal();
  caller.cancel();
  expect(await fixture.runtime.invoke(capability, null, request("alice", caller))).toEqual(cancelled);
  expect(counted.entries()).toBe(0);
  expect(caller.subscriptions).toBe(0);
  await fixture.runtime.shutdown();
  expect(clock.pending).toBe(0);
});

for (const inline of [true, false]) {
  test(`throwing ${inline ? "inline" : "asynchronous"} provider timer disposal preserves request timeout`, async () => {
    const steps: string[] = [];
    let armed = false;
    const clock = new (class extends TestClock {
      override schedule(delay: number, callback: () => void) {
        if (!armed) return super.schedule(delay, callback);
        armed = false;
        const timer = super.schedule(delay, callback);
        if (inline) callback();
        return {
          dispose() {
            steps.push("dispose");
            timer.dispose();
            callback();
            throw new Error("host timer release failed");
          },
        };
      }
    })();
    const caller = new TrackedSignal();
    const work = pendingOperation<Outcome>(clock, cancelled, () => steps.push("cancel"));
    const fixture = invocationHarness({ invoke: (_input, context) => work.start(context) }, clock);
    expect((await fixture.runtime.apply(plan([]))).success).toBe(true);
    expect((await fixture.runtime.startup()).success).toBe(true);
    armed = true;
    const pending = fixture.runtime.invoke(capability, null, request("alice", caller));
    if (!inline) {
      await work.entered;
      expect(work.state().active).toBe(true);
      clock.advance(100);
    }
    expect(await pending).toEqual({ success: false, error: { code: "provider-failed" } });
    expect(work.state()).toEqual({ active: false, cancellations: Number(!inline), cancelled: !inline });
    expect(steps).toEqual(inline ? ["dispose"] : ["dispose", "cancel"]);
    expect(caller.cancelled).toBe(false);
    expect(caller.subscriptions).toBe(0);
    expect(clock.pending).toBe(0);
    await fixture.runtime.shutdown();
  });
}

test("late timed-out provider cannot publish into a recovered scoped plugin generation", async () => {
  const clock = new TestClock();
  const work = pendingOperation<Outcome>(clock);
  const fixture = harness(
    undefined,
    {
      activate: providerActivation({ invoke: (input, context) => (input === "old" ? work.start(context) : Promise.resolve(successful)) }),
    },
    { clock },
  );
  await fixture.runtime.apply(plan());
  await fixture.runtime.demand(capability, signal());
  const oldGeneration = fixture.runtime.snapshots()[0]?.generation.generationId;
  const caller = new TrackedSignal();
  const pending = fixture.runtime.invoke(capability, "old", request("alice", caller));
  await work.entered;
  clock.advance(100);
  expect(await pending).toEqual({ success: false, error: { code: "provider-failed" } });
  expect(fixture.runtime.snapshots()[0]?.state).toBe("ready");
  expect(await fixture.runtime.invoke(capability, "still-ready", request("bob", new TrackedSignal()))).toEqual(successful);
  await fixture.runtime.apply(plan([{ id: "base", entries: [extension()], enabled: false }], "disabled"));
  await fixture.runtime.apply(plan([{ id: "base", entries: [extension()] }], "recovered"));
  await fixture.runtime.demand(capability, signal());
  expect(fixture.runtime.snapshots()[0]?.generation.generationId).not.toBe(oldGeneration);
  const recovered = fixture.runtime.snapshots();
  const eventCount = fixture.events.length;
  work.finish(successful);
  await flush();
  expect(await pending).toEqual({ success: false, error: { code: "provider-failed" } });
  expect(fixture.events.length).toBe(eventCount);
  expect(fixture.runtime.snapshots()).toEqual(recovered);
  expect(await fixture.runtime.invoke(capability, "new", request("bob", new TrackedSignal()))).toEqual(successful);
  await fixture.runtime.shutdown();
  expect(caller.subscriptions).toBe(0);
  expect(clock.pending).toBe(0);
});
