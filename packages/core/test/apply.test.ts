import { expect, test } from "bun:test";
import type { AdmissionDecision, Result } from "@pylons/contracts";
import type { CoreFailure } from "../src/types.js";
import { capability, deferred, extension, flush, harness, plan, request, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };
const invalid = { success: false, error: { code: "invalid-plan" } } satisfies Result<undefined, CoreFailure>;
const cancelled = { success: false, error: { code: "cancelled" } } satisfies Result<undefined, CoreFailure>;

test("apply requires parser identity and matching context without touching a warm incumbent", async () => {
  const incumbent = plan();
  const installation = incumbent.inventory.installations[0];
  if (!installation) throw new Error("Missing installation");
  let evaluations = 0;
  const { runtime, counts } = harness(incumbent, {
    async policy(request) {
      evaluations++;
      expect(request.selection).toBe(installation);
      expect(request.binding).toBe(installation.operatorBindings[0]);
      return { kind: "allow" };
    },
  });
  expect(await runtime.apply(incumbent)).toEqual(ok);
  expect(counts().loads).toBe(0);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  const prior = runtime.snapshots();
  const before = evaluations;
  for (const candidate of [Object.freeze({ ...incumbent }), structuredClone(incumbent), plan(undefined, "another", "different-context")]) {
    expect(await runtime.apply(candidate)).toEqual(invalid);
  }
  expect(evaluations).toBe(before);
  expect(runtime.snapshots()).toEqual(prior);
  expect((await runtime.invoke(capability, null, request())).success).toBe(true);
  expect(counts()).toMatchObject({ loads: 1, activations: 1, cleanups: 0 });
  expect(await runtime.shutdown()).toEqual(ok);
});

test.each(["throw", "timeout"])("failed preparation (%s) leaves the incumbent and queued work independent", async (failure) => {
  const original = plan();
  const a = plan(undefined, "A");
  const b = plan(undefined, "B");
  const held = deferred<AdmissionDecision>();
  const entered = deferred<void>();
  const decisions: string[] = [];
  const { runtime, clock, counts } = harness(original, {
    async policy({ selection }) {
      if (selection === a.inventory.installations[0]) {
        decisions.push("A");
        entered.resolve();
        if (failure === "throw") throw new Error("policy error");
        return held.promise;
      }
      if (selection === b.inventory.installations[0]) decisions.push("B");
      return { kind: "allow" };
    },
  });
  expect(await runtime.apply(original)).toEqual(ok);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  const prior = runtime.snapshots();
  const applying = runtime.apply(a);
  const order: string[] = [];
  void applying.then(() => order.push("A"));
  const rejected = runtime.apply({ ...b }).then((receipt) => {
    order.push("invalid");
    return receipt;
  });
  const queued = runtime.apply(b);
  expect(applying).not.toBe(queued);
  await entered.promise;
  expect(decisions).toEqual(["A"]);
  expect(order).toEqual([]);
  expect(runtime.snapshots()).toEqual(prior);
  expect((await runtime.invoke(capability, null, request())).success).toBe(true);
  if (failure === "timeout") clock.advance(100);
  expect(await applying).toEqual({ success: false, error: { code: failure === "throw" ? "unavailable" : "timeout" } });
  expect(await rejected).toEqual(invalid);
  expect(await queued).toEqual(ok);
  expect(order).toEqual(["A", "invalid"]);
  held.resolve({ kind: "allow" });
  await flush();
  expect(decisions).toEqual(["A", "B"]);
  expect(runtime.snapshots()[0]?.generation).toMatchObject({ desiredRevision: "B", appliedRevision: "r1" });
  expect(counts()).toMatchObject({ loads: 1, activations: 1, cleanups: 0 });
  expect(await runtime.shutdown()).toEqual(ok);
});

const actions: ("revoke" | "shutdown")[] = ["revoke", "shutdown"];
test.each(actions)("reentrant %s during policy preparation fences queued and late work", async (action) => {
  const a = plan(undefined, "A");
  const b = plan([{ id: "base", entries: [extension()] }], "B");
  const held = deferred<AdmissionDecision>();
  let fence: ReturnType<typeof runtime.revoke> | undefined;
  let recovery: ReturnType<typeof runtime.apply> | undefined;
  let evaluations = 0;
  const { runtime, clock, counts, events } = harness(a, {
    async policy() {
      if (++evaluations !== 1) return { kind: "allow" };
      fence = runtime[action]();
      recovery = runtime.apply(b);
      return held.promise;
    },
  });
  const applying = runtime.apply(a);
  const queued = runtime.apply(a);
  const expected: Result<undefined, CoreFailure> = action === "shutdown" ? { success: false, error: { code: "closed" } } : cancelled;
  expect(await applying).toEqual(expected);
  expect(await queued).toEqual(expected);
  expect(await fence).toEqual(ok);
  expect(await recovery).toEqual(action === "shutdown" ? expected : ok);
  held.resolve({ kind: "allow" });
  await flush();
  expect(events.flatMap((event) => (event.kind === "state-changed" ? [event.snapshot.generation.desiredRevision] : []))).toEqual(
    action === "shutdown" ? [] : ["B"],
  );
  expect(evaluations).toBe(action === "shutdown" ? 1 : 2);
  expect(counts().loads).toBe(0);
  expect(clock.pending).toBe(0);
  expect(await runtime.shutdown()).toEqual(ok);
});

test("apply is metadata-only even for startup selections; an explicit disable still commits", async () => {
  const entries = [{ ...extension(), activation: { kind: "startup" } }] satisfies ReturnType<typeof extension>[];
  const initial = plan([{ id: "base", entries }], "initial");
  const disabled = plan([{ id: "base", entries, enabled: false }], "disabled");
  const { runtime, counts } = harness(initial);
  expect(await runtime.apply(initial)).toEqual(ok);
  expect(runtime.metadata().map((entry) => entry.pluginId)).toEqual(["base"]);
  expect(counts().loads).toBe(0);
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  expect(await runtime.startup()).toEqual(ok);
  expect(runtime.snapshots()[0]?.state).toBe("ready");
  expect(await runtime.apply(disabled)).toEqual(ok);
  expect(runtime.metadata()).toEqual([]);
  expect(runtime.snapshots()).toMatchObject([{ state: "disabled", generation: { desiredRevision: "disabled" } }]);
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  expect(counts()).toMatchObject({ loads: 1, activations: 1, cleanups: 1 });
  expect(await runtime.shutdown()).toEqual(ok);
});
