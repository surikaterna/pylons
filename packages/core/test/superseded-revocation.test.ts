import { expect, test } from "bun:test";
import type { ResolvedPlan, Result, SourceFailure } from "@pylons/contracts";
import { capability, deferred, extension, harness, plan, request, signal } from "./fixtures.js";

function sourceFixture() {
  const selected = plan([{ id: "base", entries: [{ ...extension(), activation: { kind: "startup" } }] }]);
  const unauthorized = deferred<Result<ResolvedPlan, SourceFailure>>();
  const next = deferred<Result<ResolvedPlan, SourceFailure>>();
  const nextStarted = deferred<undefined>();
  let reads = 0;
  let hint = () => {};
  const h = harness(
    selected,
    {},
    {
      source: {
        onInvalidation(listener) {
          hint = listener;
          return { dispose() {} };
        },
        async read() {
          reads++;
          if (reads === 1 || reads >= 4) return { success: true, data: selected };
          if (reads === 2) return unauthorized.promise;
          nextStarted.resolve(undefined);
          return next.promise;
        },
      },
    },
  );
  return { ...h, unauthorized, next, nextStarted, reads: () => reads, hint: () => hint() };
}

test("unauthorized overtaken by a hint still fences; only a new explicit refresh reads again", async () => {
  const h = sourceFixture();
  await h.runtime.refresh();
  expect((await h.runtime.startup()).success).toBe(true);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  const first = h.runtime.refresh();
  await Promise.resolve();
  h.hint();
  h.unauthorized.resolve({ success: false, error: { code: "unauthorized" } });
  expect((await first).success).toBe(false);
  h.hint();
  expect(h.reads()).toBe(2);
  const recovery = h.runtime.refresh();
  await h.nextStarted.promise;
  h.hint();
  expect(h.reads()).toBe(3);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  expect((await h.runtime.demand(capability, signal())).success).toBe(false);
  expect((await h.runtime.startup()).success).toBe(false);
  h.next.resolve({ success: false, error: { code: "unavailable" } });
  expect((await recovery).success).toBe(false);
  expect(h.reads()).toBe(3);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  expect((await h.runtime.startup()).success).toBe(false);
  expect(h.counts().calls).toBe(1);
  expect(h.counts().activations).toBe(1);
  expect(h.clock.now()).toBe(0);
  expect((await h.runtime.refresh()).success).toBe(true);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  expect((await h.runtime.startup()).success).toBe(true);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  expect(h.counts().activations).toBe(2);
  await h.runtime.shutdown();
});
