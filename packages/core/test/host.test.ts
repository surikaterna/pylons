import { expect, test } from "bun:test";
import type { Cancellation, Provider } from "@pylons/contracts";
import { createHostRuntime, type HostRuntime, type HostRuntimeOptions, invokeHostMethod } from "../src/host.js";
import { RuntimeConfigurationError } from "../src/runtime.js";
import { capability, deferred, flush, TestClock } from "./fixtures.js";
import { TrackedSignal } from "./invocation-cancellation-fixtures.js";

const unavailable: Awaited<ReturnType<HostRuntime["invoke"]>> = { success: false, error: { code: "unavailable" } };
const clean: Awaited<ReturnType<HostRuntime["dispose"]>> = { success: true, data: undefined };

function fixture() {
  const clock = new TestClock();
  const lifetime = new TrackedSignal();
  const calls: unknown[] = [];
  const provider: Provider = {
    async invoke(input) {
      calls.push(input);
      return { success: true, data: input };
    },
  };
  const options: HostRuntimeOptions = {
    capability: { ...capability },
    authorizationId: "editor.local",
    host: "browser",
    provider,
    lifetime,
    clock,
    invocationMs: 40,
    cleanupMs: 20,
    authorized: () => true,
    isReady: () => true,
  };
  return { options, calls, clock, lifetime };
}

test("one captured registration and shared preparation serve concurrent inputs with live predicates", async () => {
  const { options, lifetime, calls, clock } = fixture();
  let allowed = true;
  options.authorized = () => allowed;
  const host = createHostRuntime(options);
  expect(Object.keys(host).sort()).toEqual(["dispose", "invoke"]);
  Object.assign(options.capability, { capabilityId: "other" });
  options.provider.invoke = async () => unavailable;
  options.authorized = () => false;
  expect(await Promise.all([host.invoke(1), host.invoke(2)])).toStrictEqual([
    { success: true, data: 1 },
    { success: true, data: 2 },
  ]);
  allowed = false;
  expect(await host.invoke(3)).toEqual(unavailable);
  expect(calls).toEqual([1, 2]);
  expect(lifetime.subscriptions).toBe(1);
  expect(await host.dispose()).toStrictEqual(clean);
  expect(lifetime.subscriptions).toBe(0);
  expect(clock.pending).toBe(0);
});

test("invalid bounds and unchecked provenance never register", () => {
  const { options, lifetime } = fixture();
  for (const ms of [0, -1, 0.5, 1.5, 2_147_483_648, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => createHostRuntime({ ...options, invocationMs: ms })).toThrow(RuntimeConfigurationError);
    expect(() => createHostRuntime({ ...options, cleanupMs: ms })).toThrow(RuntimeConfigurationError);
  }
  expect(() => createHostRuntime({ ...options, authorizationId: "" })).toThrow(RuntimeConfigurationError);
  expect(lifetime.subscriptions).toBe(0);
});

test.each([1, 2_147_483_647])("host accepts both timer bounds at %i ms", async (ms) => {
  const { options, clock } = fixture();
  const host = createHostRuntime({ ...options, invocationMs: ms, cleanupMs: ms });
  expect(await host.invoke(null)).toStrictEqual({ success: true, data: null });
  expect(await host.dispose()).toStrictEqual(clean);
  expect(clock.pending).toBe(0);
});

for (const first of ["close", "timer"]) {
  test.each(["abort", "dispose", "one-shot"])(`inline scheduling: ${first} wins for %s`, async (mode) => {
    const { options, lifetime, calls, clock } = fixture();
    const settings = { ...options, cleanupMs: 500 };
    const host = mode === "one-shot" ? undefined : createHostRuntime(settings);
    const schedule = clock.schedule.bind(clock);
    let releases = 0;
    clock.schedule = (ms, callback) => {
      if (ms !== options.invocationMs) return schedule(ms, callback);
      if (first === "timer") callback();
      if (mode === "dispose") void host?.dispose();
      else lifetime.cancel();
      if (first === "close") callback();
      return {
        dispose() {
          releases++;
          callback();
        },
      };
    };
    const { result, cleanup } = host
      ? { result: await host.invoke(null), cleanup: await host.dispose() }
      : await invokeHostMethod({
          ...settings,
          async method() {
            calls.push(null);
          },
        });
    expect(result).toStrictEqual(first === "close" ? unavailable : { success: false, error: { code: "provider-failed", reason: "timeout" } });
    expect(cleanup).toStrictEqual(clean);
    expect(calls).toEqual([]);
    expect(releases).toBe(1);
    expect(clock.pending).toBe(0);
    expect(lifetime.subscriptions).toBe(0);
  });
}

test.each(["abort", "dispose"])("winning timeout survives reentrant %s from provider cancellation", async (action) => {
  const { options, lifetime, clock } = fixture();
  const entered = deferred<void>();
  let cancellations = 0;
  options.provider.invoke = (_, context) => {
    context.cancellation.onCancel(() => {
      cancellations++;
      if (action === "abort") lifetime.cancel();
      else void host.dispose();
    });
    entered.resolve();
    return new Promise<never>(() => {});
  };
  const host = createHostRuntime(options);
  const pending = host.invoke(null);
  await entered.promise;
  clock.advance(options.invocationMs);
  expect(await pending).toStrictEqual({ success: false, error: { code: "provider-failed", reason: "timeout" } });
  expect(cancellations).toBe(1);
  expect(await host.invoke(null)).toEqual(unavailable);
  expect(await host.dispose()).toStrictEqual(clean);
  expect(clock.pending).toBe(0);
  expect(lifetime.subscriptions).toBe(0);
});

test.each(["before", "preparing", "dispatch"])("lifetime cancellation fences %s", async (phase) => {
  const { options, lifetime, calls, clock } = fixture();
  if (phase === "before") lifetime.cancel();
  const schedule = clock.schedule.bind(clock);
  clock.schedule = (ms, callback) => {
    if (ms === options.invocationMs) lifetime.cancel();
    return schedule(ms, callback);
  };
  const host = createHostRuntime(options);
  const pending = host.invoke(null);
  if (phase === "preparing") lifetime.cancel();
  expect(await pending).toEqual(unavailable);
  expect(calls).toEqual([]);
  expect(await host.dispose()).toStrictEqual(clean);
  expect(clock.pending).toBe(0);
  expect(lifetime.subscriptions).toBe(0);
});

test.each(["throw", "notify", "silent"])("registration race: %s", async (mode) => {
  const { options, calls } = fixture();
  let disposed = 0;
  let cancelled = false;
  const lifetime: Cancellation = {
    get cancelled() {
      return cancelled;
    },
    onCancel(listener) {
      if (mode === "throw") throw new Error("private");
      if (mode === "notify") listener();
      else cancelled = true;
      return { dispose: () => disposed++ };
    },
  };
  const host = createHostRuntime({ ...options, lifetime });
  expect(await host.invoke(null)).toEqual(unavailable);
  expect(calls).toEqual([]);
  expect(await host.dispose()).toStrictEqual(clean);
  expect(disposed).toBe(Number(mode !== "throw"));
});

test.each(["authorized", "isReady"])("throw, abort or dispose inside %s blocks provider entry", async (key) => {
  for (const action of ["throw", "abort", "dispose"]) {
    const { options, lifetime, calls, clock } = fixture();
    let host: HostRuntime;
    const guard = () => {
      if (!clock.pending) return true;
      if (action === "throw") throw new Error("private");
      if (action === "abort") lifetime.cancel();
      else void host.dispose();
      return true;
    };
    host = createHostRuntime({ ...options, [key]: guard });
    expect(await host.invoke(null)).toEqual(unavailable);
    expect(calls).toEqual([]);
    await host.dispose();
    expect(clock.pending).toBe(0);
  }
});

test.each(["abort", "dispose", "stale"])("in-flight %s suppresses late success", async (action) => {
  const { options, lifetime, clock } = fixture();
  let current = true;
  const entered = deferred<Cancellation>();
  const work = deferred<Awaited<ReturnType<Provider["invoke"]>>>();
  options.provider.invoke = (_, context) => {
    entered.resolve(context.cancellation);
    return work.promise;
  };
  const host = createHostRuntime({ ...options, isReady: () => current });
  const pending = host.invoke(null);
  const caller = await entered.promise;
  let nested: ReturnType<HostRuntime["dispose"]> | undefined;
  caller.onCancel(() => {
    nested = host.dispose();
  });
  if (action === "abort") lifetime.cancel();
  else if (action === "dispose") void host.dispose();
  else current = false;
  if (action !== "stale") expect(nested).toBe(host.dispose());
  work.resolve({ success: true, data: "late" });
  expect(await pending).toEqual(unavailable);
  expect(await host.dispose()).toStrictEqual(clean);
  expect(await host.invoke(null)).toEqual(unavailable);
  expect(clock.pending).toBe(0);
  expect(lifetime.subscriptions).toBe(0);
});

test("final predicate cannot publish across reentrant disposal", async () => {
  const { options, clock } = fixture();
  let host: HostRuntime;
  let settled = false;
  options.provider.invoke = async () => {
    settled = true;
    return { success: true, data: "private" };
  };
  options.authorized = () => {
    if (settled) void host.dispose();
    return true;
  };
  host = createHostRuntime(options);
  expect(await host.invoke(null)).toEqual(unavailable);
  expect(await host.dispose()).toStrictEqual(clean);
  expect(clock.pending).toBe(0);
});

test("concurrent provider failures report only proven reasons and ignore late rejection", async () => {
  const { options, clock } = fixture();
  const work = deferred<void>();
  options.provider.invoke = async (input) => {
    if (input === "explicit") {
      const error: { code: "provider-failed"; reason: string } = { code: "provider-failed", reason: "timeout" };
      return { success: false, error };
    }
    if (input === "slow") await work.promise;
    throw new Error("private");
  };
  const host = createHostRuntime(options);
  const slow = host.invoke("slow");
  expect(await host.invoke("explicit")).toStrictEqual({ success: false, error: { code: "provider-failed" } });
  expect(await host.invoke(null)).toStrictEqual({ success: false, error: { code: "provider-failed", reason: "exception" } });
  clock.advance(40);
  expect(await slow).toStrictEqual({ success: false, error: { code: "provider-failed", reason: "timeout" } });
  work.resolve();
  await flush();
  await host.dispose();
  expect(clock.pending).toBe(0);
});
