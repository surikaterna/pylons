import { expect, test } from "bun:test";
import type { Cancellation } from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";
import { createHostRuntime, type HostRuntime, invokeHostMethod } from "../src/host.js";
import { capability, flush, TestClock } from "./fixtures.js";
import { TrackedSignal } from "./invocation-cancellation-fixtures.js";

type Outcome = Awaited<ReturnType<HostRuntime["invoke"]>>;
const unavailable: Outcome = { success: false, error: { code: "unavailable" } };
const timeout: Outcome = { success: false, error: { code: "provider-failed", reason: "timeout" } };

function fixture(lifetime: Cancellation) {
  const clock = new TestClock();
  const host: "browser" = "browser";
  return { capability, host, authorizationId: "probe", clock, lifetime, invocationMs: 40, cleanupMs: 500, authorized: () => true, isReady: () => true };
}

async function earlierListener(options: ReturnType<typeof fixture>, signal: AbortSignal, shared: boolean) {
  const fire = () => options.clock.advance(options.invocationMs);
  if (!shared) {
    signal.addEventListener("abort", fire);
    return;
  }
  const other = createHostRuntime({
    ...options,
    invocationMs: 300,
    provider: {
      invoke(_, context) {
        context.cancellation.onCancel(fire);
        return new Promise(() => {});
      },
    },
  });
  const pending = other.invoke(null);
  await flush();
  return async () => {
    expect(await pending).toStrictEqual(unavailable);
    expect((await other.dispose()).success).toBe(true);
  };
}

async function race(stage: string, first: string, mode: string) {
  const controller = new AbortController();
  const options = fixture(fromAbortSignal(controller.signal));
  const { clock, lifetime } = options;
  const join = await earlierListener(options, controller.signal, mode.startsWith("shared"));
  const schedule = clock.schedule.bind(clock);
  let entries = 0;
  let cancelledAtFire: boolean | undefined;
  function run() {
    if (first === "timer") clock.advance(options.invocationMs);
    controller.abort();
  }
  clock.schedule = (ms, callback) => {
    if (ms !== options.invocationMs) return schedule(ms, callback);
    const timer = schedule(ms, () => {
      cancelledAtFire = lifetime.cancelled;
      callback();
    });
    if (stage === "registration") run();
    return timer;
  };
  function method(): Promise<never> {
    entries++;
    if (stage === "active") run();
    return new Promise(() => {});
  }
  const host = mode.endsWith("one-shot") ? undefined : createHostRuntime({ ...options, provider: { invoke: method } });
  const { result, cleanup } = host ? { result: await host.invoke(null), cleanup: await host.dispose() } : await invokeHostMethod({ ...options, method });
  expect(cancelledAtFire).toBe(first === "abort");
  expect(result).toStrictEqual(first === "timer" ? timeout : unavailable);
  expect(entries).toBe(Number(stage === "active"));
  expect(cleanup.success).toBe(true);
  await join?.();
  expect(clock.pending).toBe(0);
}

for (const stage of ["registration", "active"]) {
  for (const first of ["abort", "timer"]) {
    test.each(["native", "native one-shot", "shared", "shared one-shot"])(`${stage}: ${first} first during %s fan-out`, (mode) => race(stage, first, mode));
  }
}

test.each(["throw", "close", "live"])("watchdog consumes reentrant lifetime read once: %s", async (action) => {
  const signal = new TrackedSignal();
  let armed = false;
  let reads = 0;
  let fire = () => {};
  const options = fixture({
    onCancel: signal.onCancel.bind(signal),
    get cancelled() {
      if (!armed) return false;
      reads++;
      fire();
      if (action === "throw") throw new Error("unreadable");
      if (action === "close") void host.dispose();
      return false;
    },
  });
  const { clock } = options;
  const schedule = clock.schedule.bind(clock);
  clock.schedule = (ms, callback) => {
    if (ms === options.invocationMs) fire = callback;
    return schedule(ms, callback);
  };
  const host = createHostRuntime({ ...options, provider: { invoke: () => new Promise(() => {}) } });
  const pending = host.invoke(null);
  await flush();
  armed = true;
  fire();
  armed = false;
  expect(reads).toBe(1);
  expect(await pending).toStrictEqual(action === "live" ? timeout : unavailable);
  expect(signal.subscriptions).toBe(Number(action === "live"));
  expect((await host.dispose()).success).toBe(true);
  expect(clock.pending).toBe(0);
  expect(signal.subscriptions).toBe(0);
});

test.each(["settled", "schedule threw"])("late watchdog cannot interrogate or close a reusable host: %s", async (stage) => {
  let late = () => {};
  let reads = 0;
  let releaseReads = 0;
  const options = fixture({
    get cancelled() {
      reads++;
      return false;
    },
    onCancel: () => ({ dispose() {} }),
  });
  const { clock } = options;
  const schedule = clock.schedule.bind(clock);
  clock.schedule = (ms, callback) => {
    if (ms !== options.invocationMs) return schedule(ms, callback);
    late = callback;
    if (stage === "schedule threw") throw new Error("registration failed");
    const handle = schedule(ms, callback);
    return {
      dispose: () => {
        handle.dispose();
        const before = reads;
        callback();
        releaseReads += reads - before;
      },
    };
  };
  const host = createHostRuntime({ ...options, provider: { invoke: async () => ({ success: true, data: null }) } });
  expect((await host.invoke(null)).success).toBe(stage === "settled");
  expect(releaseReads).toBe(0);
  const before = reads;
  late();
  expect(reads).toBe(before);
  clock.schedule = schedule;
  expect((await host.invoke(null)).success).toBe(true);
  expect((await host.dispose()).success).toBe(true);
  expect(clock.pending).toBe(0);
});
