import { expect, test } from "bun:test";
import { createClock, invokeHostMethod } from "../src/host.js";
import { capability, deferred, TestClock } from "./fixtures.js";
import { TrackedSignal } from "./invocation-cancellation-fixtures.js";

type Outcome = Awaited<ReturnType<typeof invokeHostMethod>>;
const clean: Outcome["cleanup"] = { success: true, data: undefined };
const unavailable: Outcome["result"] = { success: false, error: { code: "unavailable" } };

function fixture(lifetime = new TrackedSignal()) {
  const host: "browser" = "browser";
  return {
    capability,
    authorizationId: "editor.local",
    host,
    lifetime,
    clock: new TestClock(),
    invocationMs: 40,
    cleanupMs: 20,
    authorized: () => true,
    isReady: () => true,
    async method() {},
  };
}

test("global clock and one receiver-bound void method produce null and release the lifetime", async () => {
  const clock = createClock(globalThis);
  expect(clock.now()).toBeLessThanOrEqual(globalThis.performance.now());
  const options = {
    ...fixture(),
    clock,
    calls: 0,
    authorized() {
      return this.calls <= 1;
    },
    async method() {
      this.calls++;
    },
  };
  expect(await invokeHostMethod(options)).toStrictEqual({ result: { success: true, data: null }, cleanup: clean });
  expect(options.calls).toBe(1);
  expect(options.lifetime.subscriptions).toBe(0);
});

test("clock preserves both receivers and clears an opaque handle only once", () => {
  const handle = {};
  const callback = () => {};
  const source = {
    performance: {
      time: 12,
      now() {
        return this.time;
      },
    },
    clears: 0,
    setTimeout(fn: () => void, delay: number) {
      expect(this).toBe(source);
      expect(fn).toBe(callback);
      expect(delay).toBe(7);
      return handle;
    },
    clearTimeout(timer: object) {
      expect(timer).toBe(handle);
      this.clears++;
    },
  };
  const clock = createClock(source);
  expect(clock.now()).toBe(12);
  const timer = clock.schedule(7, callback);
  timer.dispose();
  timer.dispose();
  expect(source.clears).toBe(1);
});

test("clock hands only supported whole milliseconds to the native scheduler", () => {
  const delays: number[] = [];
  const clock = createClock({
    performance: { now: () => 0 },
    setTimeout: (_, delay) => delays.push(delay),
    clearTimeout() {},
  });
  for (const delay of [-1, 0, 0.5, 1.5, 2_147_483_648, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => clock.schedule(delay, () => {})).toThrow(RangeError);
  }
  for (const delay of [1, 2_147_483_647]) clock.schedule(delay, () => {}).dispose();
  expect(delays).toEqual([1, 2_147_483_647]);
});

test.each(["abort", "timeout", "timeout then abort"])("pending method settles on %s without retry", async (mode) => {
  const options = fixture();
  const entered = deferred<void>();
  const late = deferred<void>();
  let calls = 0;
  options.method = async () => {
    calls++;
    entered.resolve();
    await late.promise;
  };
  const pending = invokeHostMethod(options);
  await entered.promise;
  if (mode === "abort") options.lifetime.cancel();
  else options.clock.advance(options.invocationMs);
  if (mode === "timeout then abort") options.lifetime.cancel();
  const timeout: Outcome["result"] = { success: false, error: { code: "provider-failed", reason: "timeout" } };
  expect(await pending).toStrictEqual({ result: mode === "abort" ? unavailable : timeout, cleanup: clean });
  late.resolve();
  expect(calls).toBe(1);
  expect(options.clock.pending).toBe(0);
  expect(options.lifetime.subscriptions).toBe(0);
});

test.each(["cleanup-failed", "cleanup-timeout"])("method exception remains primary despite %s", async (code) => {
  const options = fixture();
  const schedule = options.clock.schedule.bind(options.clock);
  options.clock.schedule = (delay, callback) => {
    if (delay !== options.cleanupMs) return schedule(delay, callback);
    if (code === "cleanup-failed") throw new Error("private timer");
    callback();
    return { dispose() {} };
  };
  options.method = async () => {
    throw new Error("private method");
  };
  expect(await invokeHostMethod(options)).toStrictEqual({
    result: { success: false, error: { code: "provider-failed", reason: "exception" } },
    cleanup: { success: false, error: { code } },
  });
  expect(options.lifetime.subscriptions).toBe(0);
  expect(options.clock.pending).toBe(0);
});

test.each(["abort", "denied", "unready", "throw", "reentrant"])("recheck after teardown fails closed: %s", async (mode) => {
  let detached = false;
  const lifetime = new TrackedSignal(() => {
    detached = true;
    if (mode === "abort") lifetime.cancel();
  });
  const options = fixture(lifetime);
  options.authorized = () => !detached || mode !== "denied";
  options.isReady = () => {
    if (!detached) return true;
    if (mode === "throw") throw new Error("private readiness");
    if (mode === "reentrant") lifetime.cancel();
    return mode !== "unready";
  };
  let called = false;
  options.method = async () => {
    called = true;
  };
  expect(await invokeHostMethod(options)).toStrictEqual({ result: unavailable, cleanup: clean });
  expect(called).toBe(true);
  expect(detached).toBe(true);
});
