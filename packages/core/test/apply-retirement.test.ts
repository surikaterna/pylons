import { expect, test } from "bun:test";
import type { AdmissionDecision, Installation, Result, RuntimeSnapshot } from "@pylons/contracts";
import type { CoreFailure, Runtime } from "../src/types.js";
import { capability, deferred, extension, flush, harness, plan, request, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };
const cancelled = { success: false, error: { code: "cancelled" } } satisfies Result<undefined, CoreFailure>;
const closed = { success: false, error: { code: "closed" } } satisfies Result<undefined, CoreFailure>;
const unavailable = { success: false, error: { code: "unavailable" } } satisfies Result<undefined, CoreFailure>;
const removed = { capabilityId: "removed", contractVersion: "opaque" };
const base = { id: "base", entries: [extension()] };
const incumbent = plan([base, { id: "removed", entries: [extension("entry", [], [removed])] }]);
const a = plan([base], "A");
const b = plan([base], "B");
const recovery = plan([base], "recovery");

function fixture() {
  const retired = deferred<typeof ok>();
  const retiring = deferred<void>();
  const preparingB = deferred<void>();
  const preparedB = deferred<AdmissionDecision>();
  const preparingRecovery = deferred<void>();
  const preparedRecovery = deferred<AdmissionDecision>();
  const evaluations: Installation[] = [];
  const cleanups: string[] = [];
  const h = harness(incumbent, {
    async activate({ configuration, providers }) {
      const leaving = configuration.definition.pluginId === "removed";
      providers.register(leaving ? removed : capability, {
        async invoke() {
          return { success: true, data: null };
        },
      });
      return {
        success: true,
        data: {
          async cleanup() {
            cleanups.push(configuration.definition.pluginId);
            if (!leaving) return ok;
            retiring.resolve();
            return retired.promise;
          },
        },
      };
    },
    async policy({ selection }) {
      evaluations.push(selection);
      if (selection === b.inventory.installations[0]) {
        preparingB.resolve();
        return preparedB.promise;
      }
      if (selection === recovery.inventory.installations[0]) {
        preparingRecovery.resolve();
        return preparedRecovery.promise;
      }
      return { kind: "allow" };
    },
  });
  return { ...h, retiring, retired, preparingB, preparedB, preparingRecovery, preparedRecovery, evaluations, cleanups };
}

async function warm(runtime: Runtime): Promise<readonly RuntimeSnapshot[]> {
  expect(await runtime.apply(incumbent)).toEqual(ok);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  expect(await runtime.demand(removed, signal())).toEqual(ok);
  return runtime.snapshots();
}

test("FIFO apply finishes irreversible retirement before preparing a queued plan", async () => {
  const f = fixture();
  const { runtime } = f;
  const prior = await warm(runtime);
  const eventCount = f.events.length;
  const applying = runtime.apply(a);
  await f.retiring.promise;
  const queued = runtime.apply(b);
  expect(applying).not.toBe(queued);
  expect(runtime.snapshots()).toEqual(prior);
  expect(runtime.metadata()).toEqual([]);
  expect((await runtime.invoke(removed, null, request())).success).toBe(false);
  expect(f.events).toHaveLength(eventCount);
  f.retired.resolve(ok);
  expect(await applying).toEqual(ok);
  await f.preparingB.promise;
  expect(runtime.snapshots()).toMatchObject([{ state: "ready", generation: { desiredRevision: "A", appliedRevision: "r1" } }]);
  expect(f.events.slice(eventCount)).toMatchObject([
    { kind: "provider-changed", ready: false },
    { kind: "state-changed", snapshot: { state: "stopped", generation: { desiredRevision: "A" } } },
  ]);
  f.preparedB.resolve({ kind: "deny", code: "untrusted" });
  expect(await queued).toEqual(ok);
  expect(runtime.snapshots()).toMatchObject([{ state: "denied", generation: { desiredRevision: "B" } }]);
  expect(f.clock.pending).toBe(0);
  expect(await runtime.shutdown()).toEqual(ok);
});

function fenceFixture(runtime: Runtime) {
  const first: RuntimeSnapshot[] = [];
  const second: RuntimeSnapshot[] = [];
  const observations: { snapshots: readonly RuntimeSnapshot[]; metadata: ReturnType<Runtime["metadata"]> }[] = [];
  const requests: (ReturnType<Runtime["invoke"]> | ReturnType<Runtime["demand"]>)[] = [];
  const jobs: ReturnType<Runtime["apply"]>[] = [];
  let repeated: ReturnType<Runtime["revoke"]> | undefined;
  runtime.onState((snapshot) => {
    first.push(snapshot);
    if (snapshot.state !== "denied" && snapshot.state !== "stopped") return;
    observations.push({ snapshots: runtime.snapshots(), metadata: runtime.metadata() });
    for (const provided of [capability, removed]) requests.push(runtime.demand(provided, signal()), runtime.invoke(provided, null, request()));
    if (repeated || snapshot.state !== "denied") return;
    jobs.push(runtime.apply(b));
    repeated = runtime.revoke();
    jobs.push(runtime.apply(recovery));
  });
  runtime.onState((snapshot) => second.push(snapshot));
  return { first, second, observations, requests, jobs, repeated: () => repeated };
}

async function expectWithdrawal(trace: ReturnType<typeof fenceFixture>, retained: RuntimeSnapshot): Promise<void> {
  expect(trace.first).toEqual(trace.second);
  expect(trace.first).toContainEqual(retained);
  expect(trace.observations).toHaveLength(trace.first.length);
  for (const observation of trace.observations) expect(observation).toEqual({ snapshots: [retained], metadata: [] });
  for (const result of await Promise.all(trace.requests)) expect(result).toEqual(unavailable);
}

test("reentrant repeated revoke invalidates recovery; a new recovery waits for retirement", async () => {
  const f = fixture();
  const { runtime } = f;
  const prior = await warm(runtime);
  const [retained, leaving] = prior;
  if (!retained || !leaving) throw new Error("Missing incumbent generations");
  const trace = fenceFixture(runtime);
  const applying = runtime.apply(a);
  await f.retiring.promise;
  const queued = runtime.apply(b);
  expect(runtime.snapshots()).toEqual(prior);
  expect(runtime.metadata()).toEqual([]);
  expect(await runtime.invoke(capability, null, request())).toEqual(unavailable);
  expect(trace.first).toEqual([]);
  const revoked = runtime.revoke();
  expect(trace.repeated()).toBe(revoked);
  expect(trace.jobs).toHaveLength(2);
  expect(await queued).toEqual(cancelled);
  expect(await trace.jobs[0]).toEqual(cancelled);
  await flush();
  expect(f.evaluations.some((selection) => selection === b.inventory.installations[0] || selection === recovery.inventory.installations[0])).toBe(false);
  // Removal is already irreversible, but the retained generation has not reached reconciliation.
  const withdrawn: RuntimeSnapshot = { ...retained, state: "denied" };
  expect(withdrawn.generation).toMatchObject({ definition: { pluginId: "base" }, desiredRevision: "r1", appliedRevision: "r1" });
  expect(runtime.snapshots()).toEqual([withdrawn]);
  expect(runtime.metadata()).toEqual([]);
  await expectWithdrawal(trace, withdrawn);
  expect(f.cleanups).toEqual(["removed", "base"]);
  f.retired.resolve(ok);
  expect(await revoked).toEqual(ok);
  expect(await applying).toEqual(cancelled);
  await f.preparingRecovery.promise;
  expect(runtime.snapshots()).toEqual([withdrawn]);
  expect(trace.first).toEqual([withdrawn, { ...leaving, state: "stopped", generation: { ...leaving.generation, desiredRevision: "A" } }]);
  await expectWithdrawal(trace, withdrawn);
  f.preparedRecovery.resolve({ kind: "allow" });
  expect(await trace.jobs[1]).toEqual(ok);
  const snapshots = runtime.snapshots();
  expect(snapshots).toMatchObject([{ state: "blocked", generation: { definition: { pluginId: "base" }, desiredRevision: "recovery" } }]);
  expect(snapshots[0]?.generation.generationId).not.toBe(retained.generation.generationId);
  expect(snapshots[0]?.generation).not.toHaveProperty("appliedRevision");
  expect(trace.first).toEqual(trace.second);
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  expect(await runtime.shutdown()).toEqual(ok);
  expect(f.cleanups).toEqual(["removed", "base", "base"]);
});

test("shutdown from a terminal observer joins retirement and preserves terminal fanout", async () => {
  const f = fixture();
  const { runtime } = f;
  await warm(runtime);
  const first: RuntimeSnapshot[] = [];
  const second: RuntimeSnapshot[] = [];
  let shutdown: ReturnType<Runtime["shutdown"]> | undefined;
  runtime.onState((snapshot) => {
    first.push(snapshot);
    if (snapshot.state === "stopped") shutdown ??= runtime.shutdown();
  });
  runtime.onState((snapshot) => second.push(snapshot));
  const applying = runtime.apply(a);
  await f.retiring.promise;
  const queued = runtime.apply(b);
  f.retired.resolve(ok);
  expect(await applying).toEqual(closed);
  expect(await queued).toEqual(closed);
  expect(shutdown).toBe(runtime.shutdown());
  expect(await shutdown).toEqual(ok);
  await flush();
  expect(first).toEqual(second);
  expect(first.map(({ state }) => state)).toEqual(["stopped", "stopped"]);
  expect(runtime.snapshots()).toMatchObject([{ state: "stopped", generation: { desiredRevision: "A" } }]);
  expect(await runtime.apply(b)).toEqual(closed);
  expect(f.clock.pending).toBe(0);
});
