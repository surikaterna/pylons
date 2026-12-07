import { expect, test } from "bun:test";
import type { Disposable, InvocationFailure, Provider, Result } from "@pylons/contracts";
import { capability, capabilityDependency, deferred, extension, harness, plan, request, signal, TestClock } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };
const value: Result<null, never> = { success: true, data: null };
const unavailable: Result<never, InvocationFailure> = { success: false, error: { code: "unavailable" } };
const needed = { ...capability, capabilityId: "needed" };
const security = { ...capability, capabilityId: "security" };
const echo: Provider = { invoke: async () => value };

function fixture(provider: Provider) {
  let required: Disposable | undefined;
  const state = { secure: true, schedule: () => {}, policy: async () => {} };
  const clock = new (class extends TestClock {
    override schedule(delay: number, callback: () => void) {
      state.schedule();
      return super.schedule(delay, callback);
    }
  })();
  const initial = plan([
    { id: "consumer", entries: [extension("consumer", [capabilityDependency(needed)])] },
    { id: "needed", entries: [extension("needed", [], [needed])] },
  ]);
  const h = harness(
    initial,
    {
      async activate(context) {
        const consumer = context.generation.definition.pluginId === "consumer";
        const handle = context.providers.register(consumer ? capability : needed, consumer ? provider : echo);
        if (!handle.success) throw new Error(handle.error.code);
        if (!consumer) required = handle.data;
        return { success: true, data: { cleanup: async () => ok } };
      },
      async policy() {
        await state.policy();
        return { kind: "allow" };
      },
    },
    {
      clock,
      securityStartupCapabilities: [security],
      hostCapabilities: [{ capability: security, provider: echo, isReady: () => state.secure }],
    },
  );
  return {
    ...h,
    clock,
    state,
    initial,
    withdraw() {
      if (!required) throw new Error("expected an active registration");
      required.dispose();
    },
  };
}

test.each(["context", "watchdog", "after-lookup"])("entry fences %s before invoking a plugin", async (stage) => {
  let gets = 0;
  let calls = 0;
  let onLookup = () => {};
  let onRead = () => {};
  const provider: Provider = {
    get invoke(): Provider["invoke"] {
      gets++;
      onLookup();
      return async function (this: Provider) {
        expect(this).toBe(provider);
        calls++;
        return value;
      };
    },
  };
  const h = fixture(provider);
  expect(await h.runtime.apply(h.initial)).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  expect(await h.runtime.invoke(capability, null, request())).toEqual(value);
  if (stage === "after-lookup")
    onLookup = () => {
      onRead = () => {
        h.state.secure = false;
      };
    };
  const result = await h.runtime.invoke(capability, null, {
    cancellation: {
      get cancelled() {
        onRead();
        return false;
      },
      onCancel: signal().onCancel,
    },
    get hostContext() {
      if (stage === "context") h.withdraw();
      if (stage === "watchdog")
        h.state.schedule = () => {
          h.state.secure = false;
        };
      return null;
    },
  });
  expect({ result, gets, calls }).toEqual({ result: unavailable, gets: stage === "after-lookup" ? 2 : 1, calls: 1 });
  await h.runtime.shutdown();
  expect(h.clock.pending).toBe(0);
});

test.each(["admission", "settlement"])("known security loss beats later cancellation at %s", async (stage) => {
  const entered = deferred<void>();
  const release = deferred<void>();
  let calls = 0;
  const hold = () => {
    entered.resolve();
    return release.promise;
  };
  const h = fixture({
    async invoke() {
      calls++;
      await hold();
      return value;
    },
  });
  expect(await h.runtime.apply(h.initial)).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  if (stage === "admission") h.state.policy = hold;
  const caller = signal();
  const pending = h.runtime.invoke(capability, null, request("test", caller));
  await entered.promise;
  h.state.secure = false;
  caller.cancel();
  release.resolve();
  expect(await pending).toEqual(unavailable);
  expect(calls).toBe(stage === "admission" ? 0 : 1);
  await h.runtime.shutdown();
});
