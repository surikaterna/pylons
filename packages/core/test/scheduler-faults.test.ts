import { expect, test } from "bun:test";
import type { CleanupFailure, Clock, Result } from "@pylons/contracts";
import type { Bounds } from "../src/types.js";
import { capability, extension, harness, plan, request, signal, TestClock } from "./fixtures.js";

const ok = { success: true, data: undefined } satisfies Result<undefined, never>;
const failed = { success: false, error: { code: "cleanup-failed" } } satisfies Result<never, CleanupFailure>;
const bounds: Bounds = { source: 100, policy: 100, load: 100, activation: 100, invocation: 100, replacement: 200, cleanup: 300 };
const candidate = (revision: string, value: number) => plan([{ id: "base", entries: [extension()], value }], revision);

function failOnceAt(duration: number) {
  const timers = new TestClock();
  let attempts = 0;
  const clock: Clock = {
    now: () => timers.now(),
    schedule(delay, callback) {
      if (delay === duration && ++attempts === 1) throw new Error("deadline registration failed");
      return timers.schedule(delay, callback);
    },
  };
  return { clock, attempts: () => attempts, pending: () => timers.pending };
}

test("replacement registration failure withdraws the incumbent and permits explicit recovery", async () => {
  const scheduler = failOnceAt(bounds.replacement);
  let replacements = 0;
  const h = harness(
    candidate("r1", 1),
    {
      async replace(revision) {
        replacements++;
        return { kind: "applied", appliedRevision: revision };
      },
    },
    { clock: scheduler.clock, bounds },
  );
  const { runtime } = h;
  expect(await runtime.refresh()).toEqual(ok);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  expect(await runtime.invoke(capability, null, request())).toMatchObject({ success: true, data: { values: { minimum: 1 } } });

  h.setPlan(candidate("r2", 2));
  // The plan is accepted, but r2 was never applied to the incumbent instance.
  expect(await runtime.refresh()).toEqual(ok);
  expect(scheduler.attempts()).toBe(1);
  expect(replacements).toBe(0);
  expect(h.counts().cleanups).toBe(1);
  expect(runtime.snapshots()[0]).toMatchObject({ state: "failed", generation: { desiredRevision: "r2", appliedRevision: "r1" } });
  expect(h.diagnostics).toContainEqual({ level: "warn", code: "activation-failed" });
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);

  h.setPlan(candidate("r3", 3));
  expect(await runtime.refresh()).toEqual(ok);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  expect(await runtime.invoke(capability, null, request())).toMatchObject({ success: true, data: { values: { minimum: 3 } } });
  expect(runtime.snapshots()[0]).toMatchObject({ state: "ready", generation: { appliedRevision: "r3" } });
  expect(await runtime.shutdown()).toEqual(ok);
  expect(scheduler.pending()).toBe(0);
});

const retirements: ReadonlyArray<"revoke" | "shutdown"> = ["revoke", "shutdown"];
for (const method of retirements) {
  test(`${method} reports a cleanup registration failure and runs the other disposers`, async () => {
    const scheduler = failOnceAt(bounds.cleanup);
    const cleanups: string[] = [];
    const h = harness(
      undefined,
      {
        async activate(context) {
          context.providers.register(capability, { invoke: async () => ({ success: true, data: null }) });
          const resource = (name: string) => ({
            async cleanup() {
              cleanups.push(name);
              return ok;
            },
          });
          context.resources.own(resource("deadline not registered"));
          context.resources.own(resource("owned resource"));
          return { success: true, data: resource("instance") };
        },
      },
      { clock: scheduler.clock, bounds },
    );
    const { runtime } = h;
    expect(await runtime.refresh()).toEqual(ok);
    expect(await runtime.demand(capability, signal())).toEqual(ok);
    expect(await runtime[method]()).toEqual(failed);
    expect(scheduler.attempts()).toBe(3);
    expect(cleanups).toEqual(["owned resource", "instance"]);
    expect(h.diagnostics).toContainEqual({ level: "warn", code: "cleanup-failed" });
    expect(runtime.snapshots()[0]?.failureCode).toBe("cleanup-failed");
    expect(await runtime.shutdown()).toEqual(failed);
    expect(scheduler.pending()).toBe(0);
  });
}
