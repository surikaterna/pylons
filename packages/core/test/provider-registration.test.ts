import { expect, test } from "bun:test";
import type {
  ActivatedInstance,
  ActivationContext,
  AdmissionDecision,
  Disposable,
  LifecycleEvent,
  Provider,
  RegistrationFailure,
  Result,
} from "@pylons/contracts";
import { capability, deferred, harness, plan, request, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };
const activation: Result<ActivatedInstance, never> = { success: true, data: { cleanup: async () => ok } };
const provider: Provider = { invoke: async () => ({ success: true, data: "selected" }) };
const obsolete: Provider = { invoke: async () => ({ success: true, data: "obsolete" }) };
const ended: Result<never, RegistrationFailure> = { success: false, error: { code: "activation-ended" } };
const closed: Result<never, RegistrationFailure> = { success: false, error: { code: "closed-generation" } };

function register(context: ActivationContext, value = provider, tuple = capability): Disposable {
  const result = context.providers.register(tuple, value);
  if (!result.success) throw new Error(result.error.code);
  return result.data;
}

function changes(events: readonly LifecycleEvent[]) {
  return events.flatMap((event) => (event.kind === "provider-changed" ? [[event.capability, event.generation.generationId, event.ready]] : []));
}

function selectedGeneration(h: ReturnType<typeof harness>): string {
  const snapshot = h.runtime.snapshots()[0];
  if (!snapshot) throw new Error("expected selected generation");
  return snapshot.generation.generationId;
}

test("async activation can replace a provisional registration without giving the old handle control of its successor", async () => {
  const activated = deferred<Disposable>();
  const entered = deferred<void>();
  const resume = deferred<void>();
  const h = harness(plan(), {
    async activate(context) {
      const old = register(context, obsolete);
      entered.resolve();
      await resume.promise;
      old.dispose();
      const replacement = register(context);
      old.dispose();
      activated.resolve(replacement);
      return activation;
    },
  });
  expect(await h.runtime.apply(plan())).toEqual(ok);
  const demand = h.runtime.demand(capability, signal());
  await entered.promise;
  expect(changes(h.events)).toEqual([]);
  resume.resolve();
  expect(await demand).toEqual(ok);
  expect(await h.runtime.invoke(capability, null, request())).toEqual({ success: true, data: "selected" });
  const generationId = selectedGeneration(h);
  const replacement = await activated.promise;
  replacement.dispose();
  replacement.dispose();
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  expect(await h.runtime.shutdown()).toEqual(ok);
  expect(changes(h.events)).toEqual([
    [capability, generationId, true],
    [capability, generationId, false],
  ]);
});

test("registration is sealed while post-factory admission is pending, before ready or publication", async () => {
  const waiting = deferred<void>();
  const admission = deferred<AdmissionDecision>();
  let retained: { context: ActivationContext; handle: Disposable } | undefined;
  const h = harness(plan(), {
    async activate(context) {
      retained = { context, handle: register(context) };
      return activation;
    },
    async policy() {
      if (!retained) return { kind: "allow" };
      waiting.resolve();
      return admission.promise;
    },
  });
  expect(await h.runtime.apply(plan())).toEqual(ok);
  const demand = h.runtime.demand(capability, signal());
  await waiting.promise;
  expect(h.runtime.snapshots()[0]?.state).toBe("activating");
  if (!retained) throw new Error("expected retained port");
  retained.handle.dispose();
  expect(retained.context.providers.register(capability, obsolete)).toEqual(ended);
  admission.resolve({ kind: "allow" });
  expect((await demand).success).toBe(false);
  expect(changes(h.events)).toEqual([]);
  expect(retained.context.providers.register(capability, obsolete)).toEqual(closed);
  await h.runtime.shutdown();
});

test.each(["state-changed", "provider-changed"])("a %s ready observer cannot refill a withdrawn registration", async (kind) => {
  const observed: LifecycleEvent[] = [];
  let retained: { context: ActivationContext; handle: Disposable } | undefined;
  const h = harness(
    plan(),
    {
      async activate(context) {
        retained = { context, handle: register(context) };
        return activation;
      },
    },
    {
      observer: {
        observe(event) {
          observed.push(event);
          if (!retained || event.kind !== kind || !(event.kind === "state-changed" ? event.snapshot.state === "ready" : event.ready)) return;
          const { handle, context } = retained;
          retained = undefined;
          handle.dispose();
          outcome = context.providers.register(capability, obsolete);
        },
      },
    },
  );
  let outcome: ReturnType<ActivationContext["providers"]["register"]> | undefined;
  expect(await h.runtime.apply(plan())).toEqual(ok);
  expect((await h.runtime.demand(capability, signal())).success).toBe(false);
  expect(outcome).toEqual(ended);
  const generationId = selectedGeneration(h);
  expect(await h.runtime.shutdown()).toEqual(ok);
  expect(changes(observed)).toEqual(
    kind === "state-changed"
      ? []
      : [
          [capability, generationId, true],
          [capability, generationId, false],
        ],
  );
});

test("plugin mutation of a registration argument cannot relabel a terminal withdrawal", async () => {
  const mutable = { ...capability };
  const h = harness(plan(), {
    async activate(context) {
      register(context, provider, mutable);
      return activation;
    },
  });
  expect(await h.runtime.apply(plan())).toEqual(ok);
  expect(await h.runtime.demand(capability, signal())).toEqual(ok);
  const generationId = selectedGeneration(h);
  Object.assign(mutable, { capabilityId: "unrelated", contractVersion: "other-version" });
  expect(await h.runtime.revoke()).toEqual(ok);
  expect(changes(h.events)).toEqual([
    [capability, generationId, true],
    [capability, generationId, false],
  ]);
  await h.runtime.shutdown();
});

test.each(["abort", "revoke", "timeout", "failure", "reject"])("a retained activation port fails closed after %s", async (ending) => {
  const active = deferred<ActivationContext>();
  const finish = deferred<void>();
  const attempted = deferred<ReturnType<ActivationContext["providers"]["register"]>>();
  const caller = signal();
  const h = harness(plan(), {
    async activate(context) {
      active.resolve(context);
      context.cancellation.onCancel(() => attempted.resolve(context.providers.register(capability, provider)));
      await finish.promise;
      if (ending === "reject") throw new Error("synthetic factory failure");
      if (ending === "failure") return { success: false, error: { code: "initialization-failed" } };
      return activation;
    },
  });
  expect(await h.runtime.apply(plan())).toEqual(ok);
  const demand = h.runtime.demand(capability, caller);
  const context = await active.promise;
  if (ending === "abort") caller.cancel();
  else if (ending === "revoke") expect(await h.runtime.revoke()).toEqual(ok);
  else if (ending === "timeout") {
    h.clock.advance(100);
    expect(context.providers.register(capability, provider)).toEqual(ended);
  } else finish.resolve();
  expect((await demand).success).toBe(false);
  expect(await attempted.promise).toEqual(closed);
  expect(context.providers.register(capability, provider)).toEqual(closed);
  finish.resolve();
  expect(await h.runtime.shutdown()).toEqual(ok);
  expect(changes(h.events)).toEqual([]);
});
