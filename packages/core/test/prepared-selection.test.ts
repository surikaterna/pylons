import { expect, test } from "bun:test";
import type { AdmissionDecision, JsonValue } from "@pylons/contracts";
import type { HostCapability } from "../src/types.js";
import { capability, capabilityDependency, deferred, extension, harness, plan, pluginDependency, request, signal } from "./fixtures.js";

test.each(["throw", "timeout"])("failed preparation (%s) does not touch the working generation", async (failure) => {
  const policyEntered = deferred<void>();
  let policy: "allow" | "deny" | "failure" = "allow";
  const h = harness(undefined, {
    async policy(): Promise<AdmissionDecision> {
      if (policy === "allow") return { kind: "allow" };
      if (policy === "deny") return { kind: "deny", code: "untrusted" };
      policyEntered.resolve();
      if (failure === "throw") throw new Error("policy unavailable");
      return new Promise(() => {});
    },
  });
  await h.runtime.apply(plan());
  await h.runtime.demand(capability, signal());
  const prior = h.runtime.snapshots();
  const work = h.counts();
  const eventCount = h.events.length;
  policy = "failure";
  const next = plan([{ id: "base", entries: [extension()], value: 8 }], "r2");
  const applying = h.runtime.apply(next);
  await policyEntered.promise;
  if (failure === "timeout") h.clock.advance(100);
  expect(await applying).toEqual({ success: false, error: { code: failure === "timeout" ? "timeout" : "unavailable" } });
  expect(h.runtime.snapshots()).toEqual(prior);
  expect(h.events).toHaveLength(eventCount);
  expect(h.counts()).toEqual(work);
  // An operation error also fails the current use without pretending that policy denied it.
  if (failure === "throw") {
    expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
    expect(h.runtime.snapshots()).toEqual(prior);
    expect(h.diagnostics.some((entry) => entry.code === "admission-denied")).toBe(false);
  }
  policy = "allow";
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  policy = "deny";
  expect((await h.runtime.apply(next)).success).toBe(true);
  expect(h.runtime.snapshots()[0]).toMatchObject({ state: "denied", generation: { desiredRevision: "r2" } });
  expect(h.counts().cleanups).toBe(1);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  await h.runtime.shutdown();
  expect(h.clock.pending).toBe(0);
});

test.each([false, true])("adding or enabling a sibling preserves unchanged applied config (enable: %s)", async (enable) => {
  const sibling = { id: "sibling", entries: [extension("sibling", [], [{ capabilityId: "sibling", contractVersion: "opaque" }])] };
  const base = { id: "base", entries: [extension()], values: { ordered: [1, 2], nested: { a: 1, ["__proto__"]: null, b: true } } };
  const incumbent = plan(enable ? [base, { ...sibling, enabled: false }] : [base]);
  const h = harness(incumbent, {
    async replace() {
      throw new Error("unchanged config must not be sent to a plugin");
    },
  });
  expect((await h.runtime.apply(incumbent)).success).toBe(true);
  expect((await h.runtime.demand(capability, signal())).success).toBe(true);
  const initial = h.runtime.snapshots()[0]?.generation;
  const reordered = plan([{ ...base, values: { nested: { b: true, ["__proto__"]: null, a: 1 }, ordered: [1, 2] } }, sibling], "r2");
  expect((await h.runtime.apply(reordered)).success).toBe(true);
  expect(h.runtime.snapshots()[0]).toMatchObject({ state: "ready", generation: { ...initial, desiredRevision: "r2", appliedRevision: "r1" } });
  expect(h.runtime.metadata().map((entry) => entry.pluginId)).toEqual(["base", "sibling"]);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  expect(h.counts()).toEqual({ activations: 1, loads: 1, cleanups: 0, calls: 1 });
  await h.runtime.shutdown();
});

test.each<[string, JsonValue, JsonValue]>([
  ["the sign of zero (-0 to +0)", { nested: [-0] }, { nested: [0] }],
  ["the sign of zero (+0 to -0)", { nested: [0] }, { nested: [-0] }],
  ["array order", { nested: [1, 2] }, { nested: [2, 1] }],
  ["an own __proto__ value", { ["__proto__"]: 1 }, { ["__proto__"]: 2 }],
  ["own key presence", { ["__proto__"]: null }, { other: null }],
])("apply replaces configuration when %s changes", async (_change, first, next) => {
  const base = { id: "base", entries: [extension()] };
  const replacements: string[] = [];
  const incumbent = plan([{ ...base, values: first }]);
  const h = harness(incumbent, {
    async activate({ configuration, providers }) {
      let values = configuration.values;
      providers.register(capability, {
        async invoke() {
          return { success: true, data: values };
        },
      });
      return {
        success: true,
        data: {
          async cleanup() {
            return { success: true, data: undefined };
          },
          async replaceConfiguration(candidate) {
            values = candidate.values;
            replacements.push(candidate.revision);
            return { kind: "applied", appliedRevision: candidate.revision };
          },
        },
      };
    },
  });
  const { runtime } = h;
  expect((await runtime.apply(incumbent)).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  expect(await runtime.invoke(capability, null, request())).toEqual({ success: true, data: first });
  const initial = runtime.snapshots()[0]?.generation;
  expect((await runtime.apply(plan([{ ...base, values: next }], "r2"))).success).toBe(true);
  expect(replacements).toEqual(["r2"]);
  expect(runtime.snapshots()[0]).toMatchObject({ state: "ready", generation: { ...initial, desiredRevision: "r2", appliedRevision: "r2" } });
  expect(await runtime.invoke(capability, null, request())).toEqual({ success: true, data: next });
  expect(h.counts()).toMatchObject({ activations: 1, loads: 1 });
  await runtime.shutdown();
});

test.each(["disabled", "denied"])("a previously %s selection publishes eligibility before demand with identical config", async (initial) => {
  const selected = { id: "base", entries: [extension()] };
  const siblingCapability = { capabilityId: "sibling", contractVersion: "opaque" };
  const sibling = { id: "sibling", entries: [extension("sibling", [], [siblingCapability])] };
  let allowed = false;
  let replacements = 0;
  const incumbentPlan = plan([{ ...selected, enabled: initial !== "disabled" }, sibling], "A");
  const h = harness(
    incumbentPlan,
    {
      async replace() {
        replacements++;
        return { kind: "failed", code: "replacement-failed" };
      },
    },
    {
      policy: {
        async evaluate({ definition }) {
          return allowed || definition.identity.pluginId === "sibling" ? { kind: "allow" } : { kind: "deny", code: "untrusted" };
        },
      },
    },
  );
  const { runtime } = h;
  expect((await runtime.apply(incumbentPlan)).success).toBe(true);
  expect((await runtime.demand(siblingCapability, signal())).success).toBe(true);
  expect(runtime.snapshots()[0]?.state).toBe(initial);
  const incumbent = runtime.snapshots()[1]?.generation;
  const events: string[] = [];
  runtime.onState(({ state, generation }) => events.push(`${generation.definition.pluginId}:${state}`));
  allowed = true;
  expect((await runtime.apply(plan([selected, sibling], "B"))).success).toBe(true);
  expect(runtime.snapshots()).toMatchObject([
    { state: "blocked", generation: { desiredRevision: "B" } },
    { state: "ready", generation: { ...incumbent, desiredRevision: "B", appliedRevision: "A" } },
  ]);
  expect(events).toEqual(["base:blocked"]);
  expect(runtime.metadata().map((entry) => entry.pluginId)).toEqual(["base", "sibling"]);
  expect(h.counts()).toMatchObject({ activations: 1, loads: 1, cleanups: 0 });
  expect(replacements).toBe(0);
  expect((await runtime.invoke(siblingCapability, null, request())).success).toBe(true);
  expect((await runtime.demand(capability, signal())).success).toBe(true);
  await runtime.shutdown();
});

test("changed operator approval cannot reuse an executable even when values and version match", async () => {
  const h = harness(undefined, {
    async replace() {
      throw new Error("changed approval must not go through config replacement");
    },
  });
  expect((await h.runtime.apply(plan())).success).toBe(true);
  expect((await h.runtime.demand(capability, signal())).success).toBe(true);
  const reapproved = plan([{ id: "base", entries: [extension()], locator: "https://fixture.invalid/reapproved" }], "r2");
  expect((await h.runtime.apply(reapproved)).success).toBe(true);
  expect(h.runtime.snapshots()[0]).toMatchObject({ state: "restart-required", generation: { desiredRevision: "r2", appliedRevision: "r1" } });
  expect((await h.runtime.demand(capability, signal())).success).toBe(false);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  expect(h.counts()).toEqual({ activations: 1, loads: 1, cleanups: 1, calls: 0 });
  await h.runtime.shutdown();
});

function mixedSelections() {
  const trace: string[] = [];
  const host = (capabilityId: string): HostCapability => ({
    capability: { capabilityId, contractVersion: "opaque" },
    isReady: () => {
      trace.push(`sample:${capabilityId}`);
      return false;
    },
    provider: {
      async invoke() {
        return { success: true, data: null };
      },
    },
  });
  const first = host("first");
  const second = host("second");
  const disabled = host("disabled");
  const optional = (entry: typeof first) => capabilityDependency(entry.capability, false);
  const initial = plan([
    { id: "down", dependencies: [pluginDependency("cycle-a")] },
    { id: "cycle-a", dependencies: [optional(second), pluginDependency("absent"), pluginDependency("cycle-b")] },
    { id: "disabled", entries: [extension("entry", [optional(disabled)])], enabled: false },
    { id: "cycle-b", dependencies: [pluginDependency("cycle-a"), optional(first), optional(second)] },
    { id: "declarations" },
  ]);
  const h = harness(
    initial,
    {
      async policy({ definition }) {
        trace.push(`policy:${definition.identity.pluginId}`);
        return { kind: "allow" };
      },
    },
    {
      hostCapabilities: [first, second, disabled],
      diagnostics: { write: ({ code }) => trace.push(code) },
    },
  );
  h.runtime.onState(({ generation }) => trace.push(`state:${generation.definition.pluginId}`));
  return { ...h, initial, trace };
}

test("prepared mixed selections preserve cycle precedence, ordered sampling and optional diagnostics", async () => {
  const { runtime, initial, trace, counts } = mixedSelections();
  expect(runtime.snapshots()).toEqual([]);
  expect((await runtime.apply(initial)).success).toBe(true);
  expect(runtime.snapshots().map(({ state, failureCode }) => [state, failureCode])).toEqual([
    ["blocked", "dependency-missing"],
    ["blocked", "dependency-cycle"],
    ["disabled", undefined],
    ["blocked", "dependency-cycle"],
    ["declaration-only", undefined],
  ]);
  expect(trace).toEqual([
    "policy:down",
    "policy:cycle-a",
    "policy:cycle-b",
    "policy:declarations",
    "sample:second",
    "sample:first",
    "sample:second",
    "unsupported-kind",
    "unsupported-kind",
    "state:down",
    "state:cycle-a",
    "state:disabled",
    "state:cycle-b",
    "state:declarations",
  ]);
  expect(counts().loads).toBe(0);
  await runtime.shutdown();
});
