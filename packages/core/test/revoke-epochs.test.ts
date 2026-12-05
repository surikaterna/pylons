import { expect, test } from "bun:test";
import type { AdmissionDecision, Cancellation, ResolvedPlan, Result, SourceFailure } from "@pylons/contracts";
import { capability, deferred, flush, harness, plan, request, signal } from "./fixtures.js";

type Read = Result<ResolvedPlan, SourceFailure>;

function sourceFixture() {
  const original = plan();
  const recovered = plan(undefined, "recovered");
  const held = [deferred<Read>(), deferred<Read>()];
  const signals: Cancellation[] = [];
  let hint = () => {};
  const h = harness(
    original,
    {},
    {
      source: {
        onInvalidation(callback) {
          hint = callback;
          return { dispose() {} };
        },
        async read(_context, cancellation) {
          signals.push(cancellation);
          const fixture = held[signals.length - 2];
          return fixture?.promise ?? { success: true, data: signals.length === 1 ? original : recovered };
        },
      },
    },
  );
  return { ...h, held, signals, hint: () => hint() };
}

test.each(["unauthorized", "success"])("pre-fence %s cannot fence or revive after fresh recovery", async (stale) => {
  const h = sourceFixture();
  const { runtime, signals } = h;
  expect((await runtime.refresh()).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  const before = runtime.refresh();
  await flush();
  h.hint();
  const revoking = runtime.revoke();
  expect(signals[1]?.cancelled).toBe(true);
  h.hint();
  await revoking;
  expect((await before).success).toBe(false);
  expect(signals).toHaveLength(2);
  const recovery = runtime.refresh();
  await flush();
  h.hint();
  expect(runtime.revoke()).toBe(revoking);
  expect(signals[2]?.cancelled).toBe(true);
  expect((await recovery).success).toBe(false);
  expect((await runtime.refresh()).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  h.held[0]?.resolve(stale === "success" ? { success: true, data: plan(undefined, "stale") } : { success: false, error: { code: "unauthorized" } });
  h.held[1]?.resolve({ success: false, error: { code: "unauthorized" } });
  await flush();
  expect(signals).toHaveLength(4);
  expect(runtime.snapshots()[0]?.generation).toMatchObject({ desiredRevision: "recovered", appliedRevision: "recovered" });
  expect((await runtime.invoke(capability, null, request())).success).toBe(true);
  await runtime.shutdown();
});

test("revoke cancels held plan preparation and it cannot apply when policy eventually allows", async () => {
  const policy = deferred<AdmissionDecision>();
  let evaluations = 0;
  const { runtime, setPlan, clock } = harness(undefined, {
    async policy() {
      return ++evaluations === 1 ? policy.promise : { kind: "allow" };
    },
  });
  const refreshing = runtime.refresh();
  await flush();
  expect(evaluations).toBe(1);
  expect(await runtime.revoke()).toEqual({ success: true, data: undefined });
  expect((await refreshing).success).toBe(false);
  expect(clock.pending).toBe(0);
  policy.resolve({ kind: "allow" });
  await flush();
  expect(runtime.snapshots()).toEqual([]);
  setPlan(plan(undefined, "next"));
  expect((await runtime.refresh()).success).toBe(true);
  expect(runtime.snapshots()[0]?.generation.desiredRevision).toBe("next");
  await runtime.shutdown();
});
