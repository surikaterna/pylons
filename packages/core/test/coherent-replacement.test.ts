import { expect, test } from "bun:test";
import type {
  ActivationContext,
  AdmissionDecision,
  ConfigReplacement,
  Disposable,
  InvocationContext,
  ResolvedPlan,
  Result,
  SourceFailure,
} from "@pylons/contracts";
import { createEventEmitter } from "../src/eventemitter.js";
import { capability, deferred, extension, type Hooks, harness, plan, request, signal } from "./fixtures.js";

const removed = { capabilityId: "removed", contractVersion: "opaque" };
const cleanupSuccess = { success: true, data: undefined } satisfies Result<undefined, never>;
const candidate = (revision: string, value: number) => plan([{ id: "base", entries: [extension()], value }], revision);

function barriers() {
  const cleanupEntered = deferred<void>();
  const cleanup = deferred<typeof cleanupSuccess>();
  const providerEntered = deferred<InvocationContext>();
  const provider = deferred<void>();
  const admissionEntered = deferred<void>();
  const admission = deferred<AdmissionDecision>();
  let holdAdmission = false;
  const replacements: string[] = [];
  const dispatches: string[] = [];
  let onCleanup: (() => void) | undefined;
  let baseRegistration: Disposable | undefined;
  const setCleanupHook = (hook: () => void) => {
    onCleanup = hook;
  };
  return {
    cleanupEntered,
    cleanup,
    providerEntered,
    provider,
    admissionEntered,
    admission,
    armAdmission: () => {
      holdAdmission = true;
    },
    async policy(): Promise<AdmissionDecision> {
      if (!holdAdmission) return { kind: "allow" };
      holdAdmission = false;
      admissionEntered.resolve();
      return admission.promise;
    },
    replacements,
    dispatches,
    setCleanupHook,
    onCleanup: () => onCleanup?.(),
    setBaseRegistration: (value: Disposable) => {
      baseRegistration = value;
    },
    withdrawBase: () => {
      if (!baseRegistration) throw new Error("Missing test registration");
      baseRegistration.dispose();
    },
  };
}

function replacementFixture(nextValue = 2) {
  const b = barriers();
  const nextRead = deferred<void>();
  const next = deferred<Result<ResolvedPlan, SourceFailure>>();
  const hints = createEventEmitter<void>();
  let reads = 0;
  const initial = plan(
    [
      { id: "base", entries: [extension()], value: 1 },
      { id: "removed", entries: [extension("entry", [], [removed])] },
    ],
    "A",
  );
  const h = harness(
    initial,
    { activate: activation(b), policy: b.policy },
    {
      source: {
        async read() {
          if (++reads === 1) return { success: true, data: initial };
          if (reads === 2) return { success: true, data: candidate("B", nextValue) };
          nextRead.resolve();
          return next.promise;
        },
        onInvalidation: hints.event,
      },
    },
  );
  return { ...h, ...b, hints, nextRead, next };
}

function activation(b: ReturnType<typeof barriers>): NonNullable<Hooks["activate"]> {
  return async (context) => {
    let configuration = context.configuration;
    const removing = configuration.definition.pluginId === "removed";
    const registration = context.providers.register(removing ? removed : capability, {
      async invoke(_input, invocation) {
        b.dispatches.push(typeof invocation.hostContext === "string" ? invocation.hostContext : "unexpected");
        const values = configuration.values;
        if (invocation.hostContext === "hold-result") {
          b.providerEntered.resolve(invocation);
          await b.provider.promise;
        }
        return { success: true, data: values };
      },
    });
    if (!removing && registration.success) b.setBaseRegistration(registration.data);
    return {
      success: true,
      data: {
        cleanup: async () => {
          if (!removing) return cleanupSuccess;
          b.cleanupEntered.resolve();
          b.onCleanup();
          return b.cleanup.promise;
        },
        async replaceConfiguration(next: ActivationContext["configuration"]): Promise<ConfigReplacement> {
          b.replacements.push(next.revision);
          configuration = next;
          return { kind: "applied", appliedRevision: next.revision };
        },
      },
    };
  };
}

test.each([false, true])("queued C cannot interrupt accepted B (C succeeds: %s)", async (success) => {
  const f = replacementFixture();
  const { runtime } = f;
  expect((await runtime.refresh()).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  expect((await runtime.demand(removed, signal())).success).toBe(true);
  const prior = runtime.snapshots();
  const eventCount = f.events.length;
  const heldResult = runtime.invoke(capability, null, request("hold-result"));
  const dispatched = await f.providerEntered.promise;
  f.armAdmission();
  const heldDispatch = runtime.invoke(capability, null, request("hold-dispatch"));
  await f.admissionEntered.promise;
  const refresh = runtime.refresh();
  await f.cleanupEntered.promise;
  f.hints.fire();
  expect(dispatched.cancellation.cancelled).toBe(true);
  expect(runtime.snapshots()).toEqual(prior);
  expect(runtime.metadata()).toEqual([]);
  expect(f.events).toHaveLength(eventCount);
  expect((await runtime.startup()).success).toBe(false);
  expect((await runtime.demand(capability, signal())).success).toBe(false);
  expect((await runtime.demand(removed, signal())).success).toBe(false);
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  expect(f.replacements).toEqual([]);
  f.cleanup.resolve(cleanupSuccess);
  await f.nextRead.promise;
  await expectPublished(f, "B", 2);
  f.next.resolve(success ? { success: true, data: candidate("C", 3) } : { success: false, error: { code: "unavailable" } });
  expect((await refresh).success).toBe(success);
  await expectPublished(f, success ? "C" : "B", success ? 3 : 2);
  const retired = prior[1]?.generation;
  expect(
    f.events.slice(eventCount).filter((event) => event.kind === "state-changed" && event.snapshot.generation.generationId === retired?.generationId),
  ).toMatchObject([{ kind: "state-changed", snapshot: { state: "stopped", generation: { ...retired, desiredRevision: "B" } } }]);
  f.admission.resolve({ kind: "allow" });
  f.provider.resolve();
  expect((await heldDispatch).success).toBe(false);
  expect((await heldResult).success).toBe(false);
  expect(f.dispatches).toEqual(["hold-result", "default", "default"]);
  expect(f.replacements).toEqual(success ? ["B", "C"] : ["B"]);
  expect(runtime.snapshots()[0]?.generation.generationId).toBe(prior[0]?.generation.generationId);
  expect(f.counts().activations).toBe(2);
  await runtime.shutdown();
  expect(f.clock.pending).toBe(0);
});

test("accepted apply freezes the blocked public view after a retained provider is withdrawn", async () => {
  const f = replacementFixture(1);
  const { runtime } = f;
  expect((await runtime.refresh()).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  expect((await runtime.demand(removed, signal())).success).toBe(true);
  f.withdrawBase();
  const prior = runtime.snapshots();
  expect(prior[0]).toMatchObject({ state: "blocked", generation: { desiredRevision: "A", appliedRevision: "A" } });
  const eventCount = f.events.length;
  const refresh = runtime.refresh();
  await f.cleanupEntered.promise;
  try {
    expect(runtime.snapshots()).toEqual(prior);
    expect(f.events).toHaveLength(eventCount);
    expect(runtime.metadata()).toEqual([]);
    expect((await runtime.demand(capability, signal())).success).toBe(false);
    expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  } finally {
    f.cleanup.resolve(cleanupSuccess);
    expect((await refresh).success).toBe(true);
    expect(runtime.snapshots()[0]).toMatchObject({ state: "blocked", generation: { desiredRevision: "B" } });
    await runtime.shutdown();
  }
});

test("shutdown reentered from prior-view readiness prevents accepting a prepared candidate", async () => {
  const dependency = { capabilityId: "host", contractVersion: "opaque" };
  const a = plan([{ id: "base", entries: [extension("entry", [{ kind: "capability", capability: dependency, required: true }])] }], "A");
  let onReady: (() => void) | undefined;
  const h = harness(
    a,
    {},
    {
      hostCapabilities: [
        {
          capability: dependency,
          isReady() {
            onReady?.();
            return true;
          },
          provider: {
            async invoke() {
              return { success: true, data: null };
            },
          },
        },
      ],
    },
  );
  const { runtime } = h;
  expect((await runtime.refresh()).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  let closing: ReturnType<typeof runtime.shutdown> | undefined;
  onReady = () => {
    onReady = undefined;
    closing = runtime.shutdown();
  };
  h.setPlan(plan([], "B"));
  expect(await runtime.refresh()).toEqual({ success: false, error: { code: "closed" } });
  expect(closing).toBe(runtime.shutdown());
  expect(await closing).toEqual(cleanupSuccess);
  expect(runtime.snapshots()[0]).toMatchObject({ state: "stopped", generation: { desiredRevision: "A", appliedRevision: "A" } });
  expect(h.counts().cleanups).toBe(1);
});

test("shutdown from a retirement callback preempts publication and joins the same cleanup", async () => {
  const f = replacementFixture();
  const { runtime } = f;
  const events: string[] = [];
  runtime.onState(({ state }) => events.push(state));
  await runtime.refresh();
  await runtime.demand(capability, signal());
  await runtime.demand(removed, signal());
  events.length = 0;
  let cleanups = 0;
  let closing: ReturnType<typeof runtime.shutdown> | undefined;
  f.setCleanupHook(() => {
    cleanups++;
    closing = runtime.shutdown();
  });
  const refresh = runtime.refresh();
  await f.cleanupEntered.promise;
  expect(closing).toBe(runtime.shutdown());
  expect(runtime.metadata()).toEqual([]);
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  f.cleanup.resolve(cleanupSuccess);
  expect(await closing).toEqual(cleanupSuccess);
  expect(await refresh).toEqual({ success: false, error: { code: "closed" } });
  expect(cleanups).toBe(1);
  expect(f.replacements).toEqual([]);
  expect(runtime.snapshots().map(({ generation }) => generation.definition.pluginId)).toEqual(["base"]);
  expect(events).toEqual(["stopped", "stopped"]);
  expect(f.clock.pending).toBe(0);
});

const fences: ("revoke" | "shutdown")[] = ["revoke", "shutdown"];
test.each(fences)("reentrant %s from a removed generation's terminal event preserves fanout", async (action) => {
  const f = replacementFixture();
  const { runtime } = f;
  expect(await runtime.refresh()).toEqual(cleanupSuccess);
  expect(await runtime.demand(capability, signal())).toEqual(cleanupSuccess);
  expect(await runtime.demand(removed, signal())).toEqual(cleanupSuccess);
  const gone = runtime.snapshots()[1]?.generation.generationId;
  if (!gone) throw new Error("Missing generation to remove");
  const start = f.events.length;
  const first: string[] = [];
  const second: string[] = [];
  let fence: ReturnType<typeof runtime.shutdown> | undefined;
  runtime.onState(({ generation, state }) => {
    if (generation.generationId !== gone) return;
    first.push(state);
    fence = runtime[action]();
  });
  runtime.onState(({ generation, state }) => {
    if (generation.generationId === gone) second.push(state);
  });
  const refreshing = runtime.refresh();
  await f.cleanupEntered.promise;
  f.cleanup.resolve(cleanupSuccess);
  expect((await refreshing).success).toBe(false);
  expect(await fence).toEqual(cleanupSuccess);
  expect(runtime.snapshots()).toMatchObject([{ state: action === "shutdown" ? "stopped" : "denied", generation: { definition: { pluginId: "base" } } }]);
  expect(first).toEqual(["stopped"]);
  expect(second).toEqual(first);
  expect(
    f.events.slice(start).flatMap<string | boolean>((event) => {
      if (event.kind === "provider-changed" && event.generation.generationId === gone) return [event.ready];
      if (event.kind === "state-changed" && event.snapshot.generation.generationId === gone) return [event.snapshot.state];
      return [];
    }),
  ).toEqual([false, "stopped"]);
  expect(await runtime.shutdown()).toEqual(cleanupSuccess);
  expect(f.clock.pending).toBe(0);
});

async function expectPublished({ runtime }: ReturnType<typeof replacementFixture>, revision: string, value: number): Promise<void> {
  expect(runtime.snapshots()).toMatchObject([{ state: "ready", generation: { desiredRevision: revision, appliedRevision: revision } }]);
  expect(runtime.metadata().map((entry) => entry.pluginId)).toEqual(["base"]);
  expect((await runtime.startup()).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  expect((await runtime.invoke(removed, null, request())).success).toBe(false);
  expect(await runtime.invoke(capability, null, request())).toEqual({ success: true, data: { minimum: value } });
}
