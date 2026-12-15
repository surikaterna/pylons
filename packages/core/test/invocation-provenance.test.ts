import { expect, test } from "bun:test";
import type { InvocationFailure, JsonValue, Provider, Result } from "@pylons/contracts";
import { createDiagnosticRuntime } from "../src/runtime.js";
import { capability, flush, plan, request, runtimeFixture, signal, TestClock } from "./fixtures.js";
import { pendingOperation, providerActivation, TrackedSignal } from "./invocation-cancellation-fixtures.js";

type Outcome = Result<JsonValue, InvocationFailure>;
const failed: Outcome = { success: false, error: { code: "provider-failed" } };

async function ready(provider: Provider, clock = new TestClock()) {
  const { options } = runtimeFixture(undefined, { activate: providerActivation(provider) }, { clock });
  const { runtime, invoke } = createDiagnosticRuntime({ ...options, bounds: { ...options.bounds, policy: 50 } });
  expect((await runtime.apply(plan())).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  return { runtime, invoke, clock };
}

test("only thrown or rejected provider errors get exception provenance", async () => {
  const { runtime, invoke, clock } = await ready({
    invoke(input) {
      if (input === "sync") throw new Error("private-sync");
      if (input === "async") return Promise.reject(new Error("private-async"));
      return Promise.resolve(failed);
    },
  });
  for (const input of ["sync", "async"]) {
    expect(await invoke(capability, input, request())).toStrictEqual({ result: failed, reason: "exception" });
    expect(await runtime.invoke(capability, input, request())).toStrictEqual(failed);
  }
  const explicit = await invoke(capability, null, request());
  expect(explicit.result).toBe(failed);
  expect(explicit.reason).toBeUndefined();
  expect(clock.pending).toBe(0);
  await runtime.shutdown();
});

test("provider method lookup exceptions are distinct from a reentrant caller guard fault", async () => {
  let fault = false;
  const { runtime, invoke } = await ready({
    get invoke(): Provider["invoke"] {
      if (!fault) throw new Error("private-lookup");
      fault = false;
      return async () => failed;
    },
  });
  expect(await invoke(capability, null, request())).toStrictEqual({ result: failed, reason: "exception" });
  fault = true;
  let thrown = false;
  const caller = {
    get cancelled() {
      if (fault || thrown) return false;
      thrown = true;
      throw new Error("private-guard");
    },
    onCancel: signal().onCancel,
  };
  expect(await invoke(capability, null, request("alice", caller))).toStrictEqual({ result: failed, reason: undefined });
  expect(thrown).toBe(true);
  await runtime.shutdown();
});

test.each(["throw", "inline-throw", "inline-dispose"])("watchdog registration: %s", async (mode) => {
  let armed = false;
  let calls = 0;
  let disposals = 0;
  let late = () => {};
  const clock = new (class extends TestClock {
    override schedule(delay: number, callback: () => void) {
      if (!armed || delay !== 100) return super.schedule(delay, callback);
      armed = false;
      late = callback;
      if (mode !== "throw") callback();
      if (mode !== "inline-dispose") throw new Error("private-schedule");
      return {
        dispose() {
          disposals++;
          callback();
          throw new Error("private-release");
        },
      };
    }
  })();
  const { runtime, invoke } = await ready(
    {
      async invoke() {
        calls++;
        return failed;
      },
    },
    clock,
  );
  armed = true;
  const outcome = await invoke(capability, null, request());
  late();
  expect(outcome).toStrictEqual({ result: failed, reason: mode === "throw" ? undefined : "timeout" });
  expect(calls).toBe(0);
  expect(disposals).toBe(Number(mode === "inline-dispose"));
  expect(clock.pending).toBe(0);
  await runtime.shutdown();
});

test("timeout survives shutdown and throwing unsubscribe during cancellation", async () => {
  const clock = new TestClock();
  const work = pendingOperation<Outcome>(clock);
  const { runtime, invoke } = await ready({ invoke: (_, context) => work.start(context) }, clock);
  const caller = new TrackedSignal(() => {
    void runtime.shutdown();
    throw new Error("private-unsubscribe");
  });
  const pending = invoke(capability, null, request("alice", caller));
  await work.entered;
  clock.advance(100);
  expect(await pending).toStrictEqual({ result: failed, reason: "timeout" });
  expect(caller.subscriptions).toBe(0);
  work.fail();
  await flush();
  expect(await pending).toStrictEqual({ result: failed, reason: "timeout" });
  await runtime.shutdown();
  expect(clock.pending).toBe(0);
});

test("overlapping invocations with identical context keep independent winning reasons", async () => {
  const clock = new TestClock();
  const slow = pendingOperation<Outcome>(clock);
  const rejecting = pendingOperation<Outcome>(clock);
  const { runtime, invoke } = await ready({ invoke: (input, context) => (input ? slow : rejecting).start(context) }, clock);
  const context = request();
  const first = invoke(capability, true, context);
  const second = invoke(capability, false, context);
  await Promise.all([slow.entered, rejecting.entered]);
  expect(clock.pending).toBe(4);
  rejecting.fail();
  await Promise.resolve();
  clock.advance(100);
  expect(await second).toStrictEqual({ result: failed, reason: "exception" });
  expect(await first).toStrictEqual({ result: failed, reason: "timeout" });
  slow.finish(failed);
  await runtime.shutdown();
  expect(clock.pending).toBe(0);
});

test("caller cancellation beats late rejection without provenance", async () => {
  const clock = new TestClock();
  const work = pendingOperation<Outcome>(clock);
  const { runtime, invoke } = await ready({ invoke: (_, context) => work.start(context) }, clock);
  const caller = signal();
  const pending = invoke(capability, null, request("alice", caller));
  await work.entered;
  caller.cancel();
  work.fail();
  clock.advance(100);
  expect(await pending).toStrictEqual({ result: { success: false, error: { code: "cancelled" } }, reason: undefined });
  await runtime.shutdown();
  expect(clock.pending).toBe(0);
});
