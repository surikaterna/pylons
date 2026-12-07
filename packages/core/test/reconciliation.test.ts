import { expect, test } from "bun:test";
import { type ConfigReplacement, type JsonValue, parseResolvedPlan } from "@pylons/contracts";
import { capability, deferred, extension, flush, harness, plan, request, signal } from "./fixtures.js";

function comparisonPlan(revision: string, schema: JsonValue, value: number) {
  const fixture = plan([{ id: "base", entries: [extension()], values: { nested: [value] } }], revision);
  const result = parseResolvedPlan({
    ...fixture,
    definitions: fixture.definitions.map((definition) => ({ ...definition, configurationSchema: schema })),
  });
  if (!result.success) throw new Error("invalid-comparison-fixture");
  return result.data;
}

test("definition equality ignores object key order and signed zero, but not array order", async () => {
  const first = { defaults: [0, { z: 1, a: 2 }] };
  const reordered = { defaults: [-0, { a: 2, z: 1 }] };
  const swapped = { defaults: [{ a: 2, z: 1 }, -0] };
  const incumbent = comparisonPlan("r1", first, 0);
  const replacements: string[] = [];
  const h = harness(incumbent, {
    async replace(revision) {
      replacements.push(revision);
      return { kind: "applied", appliedRevision: revision };
    },
  });
  const { runtime } = h;
  try {
    expect((await runtime.apply(incumbent)).success).toBe(true);
    expect((await runtime.demand(capability, signal())).success).toBe(true);
    const generationId = runtime.snapshots()[0]?.generation.generationId;
    expect((await runtime.apply(comparisonPlan("r2", reordered, 0))).success).toBe(true);
    expect(runtime.snapshots()[0]).toMatchObject({
      state: "ready",
      generation: { generationId, desiredRevision: "r2", appliedRevision: "r1" },
    });
    expect(replacements).toEqual([]);
    expect((await runtime.apply(comparisonPlan("r3", reordered, -0))).success).toBe(true);
    expect(runtime.snapshots()[0]).toMatchObject({
      state: "ready",
      generation: { generationId, desiredRevision: "r3", appliedRevision: "r3" },
    });
    expect(replacements).toEqual(["r3"]);
    expect((await runtime.apply(comparisonPlan("r4", swapped, -0))).success).toBe(true);
    expect(runtime.snapshots()[0]).toMatchObject({
      state: "restart-required",
      generation: { generationId, desiredRevision: "r4", appliedRevision: "r3" },
    });
    expect(replacements).toEqual(["r3"]);
    expect((await runtime.invoke(capability, null, request())).success).toBe(false);
    expect(h.counts()).toMatchObject({ loads: 1, activations: 1, cleanups: 1 });
  } finally {
    await runtime.shutdown();
  }
});

test("opaque revisions are not sorted; desired/applied follow actual supported config result", async () => {
  const replacement = deferred<ConfigReplacement>();
  const started = deferred<string>();
  const initial = plan(undefined, "z");
  const h = harness(initial, {
    async replace(revision) {
      started.resolve(revision);
      return replacement.promise;
    },
  });
  await h.runtime.apply(initial);
  await h.runtime.demand(capability, signal());
  const pending = h.runtime.apply(plan([{ id: "base", entries: [extension()], value: 8 }], "a"));
  expect(await started.promise).toBe("a");
  expect(h.runtime.snapshots()[0]?.generation.desiredRevision).toBe("z");
  expect(h.runtime.snapshots()[0]?.generation.appliedRevision).toBe("z");
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  replacement.resolve({ kind: "applied", appliedRevision: "a" });
  expect((await pending).success).toBe(true);
  expect(h.runtime.snapshots()[0]?.generation.desiredRevision).toBe("a");
  expect(h.runtime.snapshots()[0]?.generation.appliedRevision).toBe("a");
  await h.runtime.shutdown();
});

test("unsupported replacement and failures never claim applied and disable stays closed", async () => {
  for (const kind of ["unsupported", "restart-required", "failed", "wrong-revision"]) {
    const hooks =
      kind === "unsupported"
        ? {}
        : {
            async replace(): Promise<ConfigReplacement> {
              if (kind === "restart-required") return { kind: "restart-required" };
              if (kind === "wrong-revision") return { kind: "applied", appliedRevision: "wrong" };
              return { kind: "failed", code: "replacement-failed" };
            },
          };
    const h = harness(undefined, hooks);
    await h.runtime.apply(plan());
    await h.runtime.demand(capability, signal());
    await h.runtime.apply(plan([{ id: "base", entries: [extension()], value: 8 }], "r2"));
    expect(h.runtime.snapshots()[0]?.generation.appliedRevision).toBe("r1");
    expect(h.runtime.snapshots()[0]?.generation.desiredRevision).toBe("r2");
    expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
    await h.runtime.apply(plan([{ id: "base", entries: [extension()], enabled: false }], "r3"));
    expect((await h.runtime.demand(capability, signal())).success).toBe(false);
    expect(h.runtime.snapshots()[0]?.state).toBe("disabled");
    await h.runtime.shutdown();
  }
});

test("the incumbent has no plan timer and a wrong-context apply cannot disable or remove it", async () => {
  const h = harness();
  await h.runtime.apply(plan());
  await h.runtime.demand(capability, signal());
  expect(h.clock.pending).toBe(0);
  h.clock.advance(86_400_000);
  expect(await h.runtime.apply(plan([], "wrong-context", "other"))).toEqual({ success: false, error: { code: "invalid-plan" } });
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  expect(h.clock.pending).toBe(0);
  for (const value of [plan([{ id: "base", entries: [extension()], enabled: false }], "disable"), plan([], "remove")]) {
    const removing = value.inventory.installations.length === 0;
    const before = h.runtime.snapshots()[0]?.generation;
    const start = h.events.length;
    expect((await h.runtime.apply(value)).success).toBe(true);
    expect(h.runtime.metadata()).toHaveLength(0);
    expect((await h.runtime.demand(capability, signal())).success).toBe(false);
    expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
    if (removing) {
      expect(h.runtime.snapshots()).toEqual([]);
      expect(h.events.slice(start)).toMatchObject([
        { kind: "state-changed", snapshot: { state: "stopped", generation: { ...before, desiredRevision: "remove" } } },
      ]);
    } else {
      expect(h.runtime.snapshots()).toMatchObject([{ state: "disabled" }]);
    }
  }
  await h.runtime.shutdown();
  expect(h.clock.pending).toBe(0);
});

test("shutdown during replacement prevents late application", async () => {
  const replacing = deferred<string>();
  const completion = deferred<ConfigReplacement>();
  const h = harness(undefined, {
    async replace(revision) {
      replacing.resolve(revision);
      return completion.promise;
    },
  });
  await h.runtime.apply(plan());
  await h.runtime.demand(capability, signal());
  const pending = h.runtime.apply(plan([{ id: "base", entries: [extension()], value: 8 }], "r2"));
  await replacing.promise;
  await h.runtime.shutdown();
  completion.resolve({ kind: "applied", appliedRevision: "r2" });
  await pending;
  await flush();
  expect(h.runtime.snapshots()[0]?.generation.appliedRevision).toBe("r1");
  expect(h.runtime.snapshots()[0]?.state).toBe("stopped");
  expect(h.clock.pending).toBe(0);
});

test.each(["shutdown", "live"])("unactivated reconfiguration publishes a coherent view before notifying (%s)", async (mode) => {
  const h = harness();
  await h.runtime.apply(plan());
  const original = h.runtime.snapshots()[0]?.generation.generationId;
  const events: string[] = [];
  let closed = false;
  let observedRevision: string | undefined;
  h.runtime.onState(({ state }) => {
    if (state !== "stopped" || closed) return;
    closed = true;
    observedRevision = h.runtime.snapshots()[0]?.generation.desiredRevision;
    if (mode === "shutdown") void h.runtime.shutdown();
  });
  h.runtime.onState(({ state }) => events.push(state));
  const result = await h.runtime.apply(plan([{ id: "base", entries: [extension()], value: 7 }], "r2"));
  const final = h.runtime.snapshots()[0];
  expect(observedRevision).toBe("r2");
  if (mode === "live") {
    expect(result.success).toBe(true);
    expect(events).toEqual(["stopped", "blocked"]);
    expect(final?.generation.generationId).not.toBe(original);
    expect(final?.generation.desiredRevision).toBe("r2");
    expect((await h.runtime.demand(capability, signal())).success).toBe(true);
  } else {
    expect(events).not.toContain("blocked");
    expect(result).toEqual({ success: false, error: { code: "closed" } });
    expect(events.at(-1)).toBe("stopped");
    expect(final?.generation.generationId).not.toBe(original);
    expect(final?.state).toBe("stopped");
  }
  await h.runtime.shutdown();
});
