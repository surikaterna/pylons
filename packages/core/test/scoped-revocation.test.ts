import { expect, test } from "bun:test";
import type { ActivatedInstance, ActivationContext, ActivationFailure, AdmissionDecision, InvocationContext, Provider, Result } from "@pylons/contracts";
import { capability, deferred, extension, flush, harness, plan, request, signal } from "./fixtures.js";

function externalFixture(securityRequired = true) {
  let calls = 0;
  const security = { capabilityId: "security", contractVersion: "opaque" };
  const provider: Provider = {
    async invoke() {
      calls++;
      return { success: true, data: null };
    },
  };
  const h = harness(
    undefined,
    {},
    {
      hostCapabilities: [capability, security].map((value) => ({ capability: value, isReady: () => true, provider })),
      securityStartupCapabilities: securityRequired ? [security] : [],
    },
  );
  return { ...h, security, calls: () => calls };
}

function pendingStartup() {
  let count = 0;
  let cleaned = 0;
  const entered = deferred<ActivationContext>();
  const completion = deferred<Result<ActivatedInstance, ActivationFailure>>();
  const instance = (): ActivatedInstance => ({
    async cleanup() {
      cleaned++;
      return { success: true, data: undefined };
    },
  });
  return {
    entered,
    completion,
    instance,
    cleaned: () => cleaned,
    async activate(context: ActivationContext): Promise<Result<ActivatedInstance, ActivationFailure>> {
      count++;
      context.providers.register(capability, {
        async invoke() {
          return { success: true, data: null };
        },
      });
      if (count !== 1) return { success: true, data: instance() };
      entered.resolve(context);
      return completion.promise;
    },
  };
}

test("revocation prevents pending startup from succeeding in a recovered external security epoch", async () => {
  const selected = plan([{ id: "base", entries: [{ ...extension(), activation: { kind: "startup" } }] }]);
  const pending = pendingStartup();
  const security = { capabilityId: "security", contractVersion: "opaque" };
  const provider: Provider = {
    async invoke() {
      return { success: true, data: null };
    },
  };
  const h = harness(
    selected,
    { activate: pending.activate },
    {
      securityStartupCapabilities: [security],
      hostCapabilities: [{ capability: security, isReady: () => true, provider }],
    },
  );
  await h.runtime.apply(selected);
  const old = h.runtime.startup();
  const context = await pending.entered.promise;
  await h.runtime.revoke();
  expect(context.cancellation.cancelled).toBe(true);
  expect((await h.runtime.demand(security, signal())).success).toBe(false);
  expect((await h.runtime.invoke(security, null, request())).success).toBe(false);
  await h.runtime.apply(selected);
  pending.completion.resolve({ success: true, data: pending.instance() });
  expect((await old).success).toBe(false);
  await flush();
  expect(pending.cleaned()).toBe(1);
  expect(h.events.some((value) => value.kind === "provider-changed" && value.ready)).toBe(false);
  expect((await h.runtime.startup()).success).toBe(true);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  expect(h.counts().activations).toBe(2);
  await h.runtime.shutdown();
  expect(pending.cleaned()).toBe(2);
  expect(h.clock.pending).toBe(0);
});

test.each([false, true])("revoke closes external admission even with no selections (security requirement %s)", async (securityRequired) => {
  const h = externalFixture(securityRequired);
  expect((await h.runtime.apply(plan([]))).success).toBe(true);
  expect((await h.runtime.startup()).success).toBe(true);
  expect((await h.runtime.demand(capability, signal())).success).toBe(true);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  expect((await h.runtime.revoke()).success).toBe(true);
  expect((await h.runtime.startup()).success).toBe(false);
  for (const value of [capability, h.security]) {
    expect((await h.runtime.demand(value, signal())).success).toBe(false);
    expect((await h.runtime.invoke(value, null, request())).success).toBe(false);
  }
  expect(await h.runtime.apply(plan([], "wrong", "other"))).toEqual({ success: false, error: { code: "invalid-plan" } });
  expect((await h.runtime.startup()).success).toBe(false);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  expect(h.calls()).toBe(1);
  expect(h.clock.now()).toBe(0);
  expect((await h.runtime.apply(plan([], "accepted"))).success).toBe(true);
  expect((await h.runtime.startup()).success).toBe(true);
  expect((await h.runtime.demand(capability, signal())).success).toBe(true);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  expect(h.calls()).toBe(2);
  await h.runtime.shutdown();
});

test("one runtime's revocation cannot close another runtime's external admission with the same grant", async () => {
  const a = externalFixture();
  const b = externalFixture();
  const initial = plan([]);
  await Promise.all([a.runtime.apply(initial), b.runtime.apply(initial)]);
  await a.runtime.revoke();
  expect((await a.runtime.startup()).success).toBe(false);
  expect((await a.runtime.invoke(capability, null, request())).success).toBe(false);
  expect((await b.runtime.startup()).success).toBe(true);
  expect((await b.runtime.demand(capability, signal())).success).toBe(true);
  expect((await b.runtime.invoke(capability, null, request())).success).toBe(true);
  expect(a.calls()).toBe(0);
  expect(b.calls()).toBe(1);
  await Promise.all([a.runtime.shutdown(), b.runtime.shutdown()]);
});

test("revocation cancels an external invocation and rejects its late result even after authorized recovery", async () => {
  let calls = 0;
  const started = deferred<InvocationContext>();
  const completion = deferred<Result<null, { readonly code: "provider-failed" }>>();
  const h = harness(
    undefined,
    {},
    {
      hostCapabilities: [
        {
          capability,
          isReady: () => true,
          provider: {
            async invoke(_input, context) {
              calls++;
              if (calls !== 1) return { success: true, data: null };
              started.resolve(context);
              return completion.promise;
            },
          },
        },
      ],
    },
  );
  await h.runtime.apply(plan([]));
  const old = h.runtime.invoke(capability, null, request());
  const context = await started.promise;
  await h.runtime.revoke();
  expect(context.cancellation.cancelled).toBe(true);
  expect((await h.runtime.startup()).success).toBe(false);
  await h.runtime.apply(plan([], "recovered"));
  completion.resolve({ success: true, data: null });
  expect((await old).success).toBe(false);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  expect(calls).toBe(2);
  await h.runtime.shutdown();
  expect(h.clock.pending).toBe(0);
});

test("revocation during artifact admission cannot dispatch in a recovered admission epoch", async () => {
  const started = deferred<void>();
  const decision = deferred<AdmissionDecision>();
  let hold = false;
  const h = harness(undefined, {
    async policy() {
      if (!hold) return { kind: "allow" };
      hold = false;
      started.resolve();
      return decision.promise;
    },
  });
  await h.runtime.apply(plan());
  await h.runtime.demand(capability, signal());
  hold = true;
  const old = h.runtime.invoke(capability, null, request());
  await started.promise;
  await h.runtime.revoke();
  await h.runtime.apply(plan(undefined, "recovered"));
  await h.runtime.demand(capability, signal());
  decision.resolve({ kind: "allow" });
  expect((await old).success).toBe(false);
  expect(h.counts().calls).toBe(0);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  expect(h.counts().calls).toBe(1);
  await h.runtime.shutdown();
  expect(h.clock.pending).toBe(0);
});
