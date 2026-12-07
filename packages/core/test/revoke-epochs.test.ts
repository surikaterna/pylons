import { expect, test } from "bun:test";
import type { AdmissionDecision, Result } from "@pylons/contracts";
import type { CoreFailure } from "../src/types.js";
import { capability, deferred, flush, harness, plan, request, signal } from "./fixtures.js";

function heldPreparation(revision: string) {
  const candidate = plan(undefined, revision);
  return { candidate, entered: deferred<void>(), decision: deferred<AdmissionDecision>() };
}

test.each(["deny", "allow"])("late policy %s from fenced transactions cannot alter fresh recovery", async (stale) => {
  const initial = plan();
  const old = heldPreparation("stale");
  const aborted = heldPreparation("aborted-recovery");
  const { runtime, clock, events } = harness(initial, {
    async policy({ selection }) {
      const held = [old, aborted].find(({ candidate }) => selection === candidate.inventory.installations[0]);
      if (!held) return { kind: "allow" };
      held.entered.resolve();
      return held.decision.promise;
    },
  });
  const cancelled: Result<undefined, CoreFailure> = { success: false, error: { code: "cancelled" } };
  expect((await runtime.apply(initial)).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  const before = runtime.apply(old.candidate);
  await old.entered.promise;
  const revoking = runtime.revoke();
  await revoking;
  expect(await before).toEqual(cancelled);
  const recovery = runtime.apply(aborted.candidate);
  await aborted.entered.promise;
  expect(runtime.revoke()).toBe(revoking);
  expect(await recovery).toEqual(cancelled);
  expect(clock.pending).toBe(0);
  expect((await runtime.apply(plan(undefined, "recovered"))).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  const eventCount = events.length;
  old.decision.resolve(stale === "allow" ? { kind: "allow" } : { kind: "deny", code: "unauthorized" });
  aborted.decision.resolve({ kind: "deny", code: "unauthorized" });
  await flush();
  expect(events).toHaveLength(eventCount);
  expect(runtime.snapshots()[0]?.generation).toMatchObject({ desiredRevision: "recovered", appliedRevision: "recovered" });
  expect((await runtime.invoke(capability, null, request())).success).toBe(true);
  await runtime.shutdown();
});

test("revoke cancels held plan preparation and it cannot apply when policy eventually allows", async () => {
  const policy = deferred<AdmissionDecision>();
  let evaluations = 0;
  const { runtime, clock } = harness(undefined, {
    async policy() {
      return ++evaluations === 1 ? policy.promise : { kind: "allow" };
    },
  });
  const applying = runtime.apply(plan());
  await flush();
  expect(evaluations).toBe(1);
  expect(await runtime.revoke()).toEqual({ success: true, data: undefined });
  expect(await applying).toEqual({ success: false, error: { code: "cancelled" } });
  expect(clock.pending).toBe(0);
  policy.resolve({ kind: "allow" });
  await flush();
  expect(runtime.snapshots()).toEqual([]);
  expect((await runtime.apply(plan(undefined, "next"))).success).toBe(true);
  expect(runtime.snapshots()[0]?.generation.desiredRevision).toBe("next");
  await runtime.shutdown();
});
