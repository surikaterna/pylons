import { expect, test } from "bun:test";
import type { ActivationContext, Cancellation, InvocationContext, Result } from "@pylons/contracts";
import { capability, deferred, harness, plan, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };

function expectCancellationOpaque(cancellation: Cancellation): void {
  expect(Reflect.ownKeys(cancellation)).toEqual(["onCancel"]);
  for (const key of ["emitter", "cancelledState", "subscriptions"]) {
    expect(Reflect.has(cancellation, key)).toBe(false);
  }
}

test("plugin lifecycle ports hide host state without changing registration or cancellation", async () => {
  const activation = deferred<ActivationContext>();
  const invocation = deferred<InvocationContext>();
  const { runtime, clock } = harness(plan(), {
    async activate(context) {
      context.providers.register(capability, {
        async invoke(_input, context) {
          invocation.resolve(context);
          return { success: true, data: null };
        },
      });
      activation.resolve(context);
      return { success: true, data: { cleanup: async () => ok } };
    },
  });
  expect(await runtime.apply(plan())).toEqual(ok);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  const { providers, cancellation } = await activation.promise;
  expect(Reflect.ownKeys(providers)).toEqual([]);
  expect(Reflect.ownKeys({ ...providers })).toEqual([]);
  for (const key of ["providers", "closed", "published", "declared", "generation", "observation", "current", "remove"]) {
    expect(Reflect.has(providers, key)).toBe(false);
  }
  expectCancellationOpaque(cancellation);
  let notifications = 0;
  cancellation.onCancel(() => {
    notifications++;
  });
  const call = { cancellation: signal() };
  expect(await runtime.invoke(capability, null, call)).toEqual({ success: true, data: null });
  const context = await invocation.promise;
  expect(Object.isFrozen(context)).toBe(true);
  expect(context).not.toBe(call);
  expect(context.cancellation).not.toBe(call.cancellation);
  expect(Reflect.ownKeys(context)).toEqual(["cancellation"]);
  expectCancellationOpaque(context.cancellation);
  expect(await runtime.shutdown()).toEqual(ok);
  expect(cancellation.cancelled).toBe(true);
  expect(notifications).toBe(1);
  expect(clock.pending).toBe(0);
});
