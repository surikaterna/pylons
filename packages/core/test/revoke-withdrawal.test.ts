import { expect, test } from "bun:test";
import type { LifecycleEvent, Result, RuntimeSnapshot } from "@pylons/contracts";
import { capability, deferred, extension, flush, type Hooks, harness, plan, request, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };
const invoked: Result<null, never> = { success: true, data: null };
const secondary = { capabilityId: "secondary", contractVersion: "opaque" };
const capabilities = [capability, secondary];
const candidate = (revision: string) => plan([{ id: "base", entries: [extension("entry", [], capabilities)] }], revision);

function controls() {
  const held = deferred<typeof ok>();
  const entered = deferred<void>();
  const calls = { reads: 0, policy: 0, cleanup: 0, invoke: 0, replace: 0 };
  let reenter = () => {};
  const hooks: Hooks = {
    async policy() {
      calls.policy++;
      return calls.reads === 1 ? { kind: "allow" } : { kind: "deny", code: "unauthorized" };
    },
    async activate({ providers }) {
      for (const provided of capabilities)
        providers.register(provided, {
          async invoke() {
            calls.invoke++;
            return invoked;
          },
        });
      return {
        success: true,
        data: {
          async cleanup() {
            calls.cleanup++;
            reenter();
            entered.resolve();
            return held.promise;
          },
          async replaceConfiguration() {
            calls.replace++;
            return { kind: "failed", code: "replacement-failed" };
          },
        },
      };
    },
  };
  return {
    held,
    entered,
    calls,
    hooks,
    reenter: () => reenter(),
    onWithdrawal(callback: () => void) {
      reenter = callback;
    },
  };
}

function fixture(phase: string) {
  const c = controls();
  const events: LifecycleEvent[] = [];
  const first: RuntimeSnapshot[] = [];
  const second: RuntimeSnapshot[] = [];
  const h = harness(candidate("r1"), c.hooks, {
    source: {
      async read() {
        return { success: true, data: candidate(`r${++c.calls.reads}`) };
      },
    },
    observer: {
      observe(event) {
        events.push(event);
        if (phase === "provider" && event.kind === "provider-changed" && !event.ready) c.reenter();
        if (phase === "observer" && event.kind === "state-changed" && event.snapshot.state === "denied") c.reenter();
      },
    },
  });
  h.runtime.onState((event) => {
    first.push(event);
    if (phase === "subscriber" && event.state === "denied") c.reenter();
  });
  h.runtime.onState((event) => second.push(event));
  return { ...h, ...c, events, first, second };
}

test.each(["cleanup", "provider", "observer", "subscriber"])("reentrant revoke at %s delivers only truthful withdrawals", async (phase) => {
  const f = fixture(phase);
  const { runtime } = f;
  expect(await runtime.refresh()).toEqual(ok);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  expect(await runtime.invoke(capability, null, request())).toEqual(invoked);
  const [ready] = runtime.snapshots();
  if (!ready) throw new Error("Missing ready generation");
  expect(ready.state).toBe("ready");
  const denied: RuntimeSnapshot = { ...ready, state: "denied", generation: { ...ready.generation, desiredRevision: "r2" } };
  const fences: ReturnType<typeof runtime.revoke>[] = [];
  const during: unknown[] = [];
  f.onWithdrawal(() => {
    fences.push(runtime.revoke());
    during.push([runtime.snapshots(), runtime.metadata()]);
  });
  const refresh = runtime.refresh();
  await f.entered.promise;
  await expectPending(fences[0]);
  f.held.resolve(ok);
  expect((await refresh).success).toBe(false);
  expect(fences).toHaveLength(phase === "provider" ? 3 : phase === "cleanup" ? 1 : 2);
  const revoke = runtime.revoke();
  for (const fence of fences) expect(fence).toBe(revoke);
  for (const snapshot of during) expect(snapshot).toEqual([[denied], []]);
  expect(await revoke).toEqual(ok);
  expect(runtime.snapshots()).toEqual([denied]);
  expect(runtime.metadata()).toEqual([]);
  expectRequestsFenced(await runtime.demand(capability, signal()), await runtime.invoke(capability, null, request()));
  expect(f.calls).toEqual({ reads: 2, policy: 8, cleanup: 1, invoke: 1, replace: 0 });
  expect(f.counts()).toEqual({ loads: 1, activations: 1, cleanups: 0, calls: 0, authorizations: 1 });
  expectFeeds(f, ready, denied);
  await runtime.shutdown();
  expect(f.calls.cleanup).toBe(1);
});

async function expectPending(cleanup: Promise<unknown> | undefined): Promise<void> {
  if (!cleanup) throw new Error("Missing revocation");
  let settled = false;
  void cleanup.then(() => {
    settled = true;
  });
  await flush();
  expect(settled).toBe(false);
}

function expectRequestsFenced(demand: unknown, invocation: unknown): void {
  expect(demand).toEqual({ success: false, error: { code: "unavailable" } });
  expect(invocation).toEqual({ success: false, error: { code: "unavailable" } });
}

function expectFeeds(f: ReturnType<typeof fixture>, ready: RuntimeSnapshot, denied: RuntimeSnapshot): void {
  const states = f.events.flatMap((event) => (event.kind === "state-changed" ? [event.snapshot] : []));
  expect(states.map(({ state }) => state)).toEqual(["blocked", "loading", "activating", "ready", "denied"]);
  expect(states.slice(-2)).toEqual([ready, denied]);
  expect(f.first).toEqual(states);
  expect(f.second).toEqual(states);
  expect(f.events.filter((event) => event.kind === "provider-changed")).toEqual(
    [true, false].flatMap((visible) =>
      capabilities.map((provided) => ({
        kind: "provider-changed",
        ready: visible,
        capability: provided,
        generation: (visible ? ready : denied).generation,
      })),
    ),
  );
}

function replacementFixture() {
  const pair = (revision: string, value: number) =>
    plan(
      [
        { id: "base", entries: [extension()], value },
        { id: "other", entries: [extension("entry", [], [secondary])], value },
      ],
      revision,
    );
  const replaced: string[] = [];
  const cleaned: string[] = [];
  let reenter = () => {};
  const activate: NonNullable<Hooks["activate"]> = async (context) => {
    const id = context.generation.definition.pluginId;
    context.providers.register(id === "base" ? capability : secondary, {
      async invoke() {
        return invoked;
      },
    });
    return {
      success: true,
      data: {
        async replaceConfiguration(configuration) {
          replaced.push(id);
          return id === "base" ? { kind: "applied", appliedRevision: configuration.revision } : { kind: "restart-required" };
        },
        async cleanup() {
          cleaned.push(id);
          if (id === "other") reenter();
          return ok;
        },
      },
    };
  };
  const h = harness(pair("r1", 1), { activate });
  return {
    ...h,
    replaced,
    cleaned,
    next: pair("r2", 2),
    duringCleanup(callback: () => void) {
      reenter = callback;
    },
  };
}

test("revoking during retirement drops a buffered ready transition from an earlier replacement", async () => {
  const f = replacementFixture();
  const { runtime } = f;
  const states: RuntimeSnapshot[] = [];
  runtime.onState((state) => states.push(state));
  expect(await runtime.refresh()).toEqual(ok);
  for (const provided of capabilities) expect(await runtime.demand(provided, signal())).toEqual(ok);
  const previousStates = states.length;
  const previousEvents = f.events.length;
  let revoke: ReturnType<typeof runtime.revoke> | undefined;
  f.duringCleanup(() => {
    revoke = runtime.revoke();
  });
  f.setPlan(f.next);
  expect((await runtime.refresh()).success).toBe(false);
  expect(revoke).toBe(runtime.revoke());
  expect(await revoke).toEqual(ok);
  expect(f.replaced).toEqual(["base", "other"]);
  expect(f.cleaned).toEqual(["other", "base"]);
  const snapshots = [...runtime.snapshots()];
  expect(snapshots.map(({ state }) => state)).toEqual(["denied", "denied"]);
  expect(states.slice(previousStates)).toEqual(snapshots);
  const events = f.events.slice(previousEvents);
  expect(events.flatMap((event) => (event.kind === "state-changed" ? [event.snapshot] : []))).toEqual(snapshots);
  expect(events.flatMap((event) => (event.kind === "provider-changed" ? [[event.capability, event.ready]] : []))).toEqual([
    [secondary, false],
    [capability, false],
  ]);
  expect(runtime.metadata()).toEqual([]);
  await runtime.shutdown();
  expect(f.cleaned).toEqual(["other", "base"]);
});

test("revoking at the first provider announcement withdraws only the visible provider", async () => {
  const events: LifecycleEvent[] = [];
  let revoke = () => {};
  const { runtime, counts } = harness(
    candidate("r1"),
    {},
    {
      observer: {
        observe(event) {
          events.push(event);
          if (event.kind === "provider-changed" && event.ready) revoke();
        },
      },
    },
  );
  let cleanup: ReturnType<typeof runtime.revoke> | undefined;
  revoke = () => {
    cleanup = runtime.revoke();
  };
  expect(await runtime.refresh()).toEqual(ok);
  expect((await runtime.demand(capability, signal())).success).toBe(false);
  expect(await cleanup).toEqual(ok);
  expect(events.flatMap((event) => (event.kind === "provider-changed" ? [[event.capability, event.ready]] : []))).toEqual([
    [capability, true],
    [capability, false],
  ]);
  expect(runtime.snapshots().map(({ state }) => state)).toEqual(["denied"]);
  expect(runtime.metadata()).toEqual([]);
  expect(counts()).toEqual({ loads: 1, activations: 1, cleanups: 1, calls: 0, authorizations: 0 });
  await runtime.shutdown();
  expect(counts().cleanups).toBe(1);
});
