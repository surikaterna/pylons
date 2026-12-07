import { expect, test } from "bun:test";
import type { ActivationContext, Cancellation, ConfigReplacement, JsonValue, Result, RuntimeSnapshot } from "@pylons/contracts";
import { capability, deferred, extension, flush, type Hooks, harness, plan, request, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };

function operations() {
  return {
    firstCleanup: deferred<typeof ok>(),
    lateCleanup: deferred<typeof ok>(),
    output: deferred<Result<JsonValue, never>>(),
    replacement: deferred<ConfigReplacement>(),
    invoking: deferred<Cancellation>(),
    replacing: deferred<Cancellation>(),
    primary: deferred<ActivationContext>(),
  };
}

function fixture() {
  const held = operations();
  const calls = { cleanups: 0, late: 0, invocations: 0, cancelled: 0 };
  let reenter = () => {};
  const activate: NonNullable<Hooks["activate"]> = async (ctx) => {
    ctx.providers.register(capability, {
      async invoke(_input, context) {
        calls.invocations++;
        if (context.hostContext !== "hold") return { success: true, data: ctx.generation.generationId };
        context.cancellation.onCancel(() => calls.cancelled++);
        held.invoking.resolve(context.cancellation);
        return held.output.promise;
      },
    });
    held.primary.resolve(ctx);
    return {
      success: true,
      data: {
        async cleanup() {
          if (++calls.cleanups !== 1) return ok;
          reenter();
          return held.firstCleanup.promise;
        },
        async replaceConfiguration(_config, cancellation) {
          held.replacing.resolve(cancellation);
          return held.replacement.promise;
        },
      },
    };
  };
  const h = harness(undefined, { activate });
  return {
    ...h,
    ...held,
    calls,
    duringCleanup: (callback: () => void) => {
      reenter = callback;
    },
    lateResource: {
      async cleanup() {
        calls.late++;
        return held.lateCleanup.promise;
      },
    },
  };
}

async function beginReplacement(f: ReturnType<typeof fixture>) {
  const { runtime } = f;
  expect(await runtime.apply(plan())).toEqual(ok);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  const original = runtime.snapshots()[0]?.generation.generationId;
  const invoking = runtime.invoke(capability, null, request("hold"));
  const invocationSignal = await f.invoking.promise;
  const replacing = runtime.apply(plan([{ id: "base", entries: [extension()], value: 5 }], "next"));
  const replacementSignal = await f.replacing.promise;
  return { invoking, replacing, invocationSignal, replacementSignal, original };
}

async function finish(
  f: ReturnType<typeof fixture>,
  mode: string,
  recovery: ReturnType<typeof f.runtime.apply> | undefined,
  shutdown: ReturnType<typeof f.runtime.shutdown> | undefined,
) {
  const { runtime } = f;
  if (mode === "shutdown") {
    expect(shutdown).toBe(runtime.shutdown());
    expect(await shutdown).toEqual(ok);
    expect(await recovery).toEqual({ success: false, error: { code: "closed" } });
  } else {
    expect(await recovery).toEqual(ok);
    expect(await runtime.demand(capability, signal())).toEqual(ok);
    expect((await runtime.invoke(capability, null, request())).success).toBe(true);
  }
}

test.each(["recover", "shutdown"])("reentrant cleanup joins revoke, cancels replacement and invocation, then %s", async (mode) => {
  const f = fixture();
  const { runtime } = f;
  const events: RuntimeSnapshot[] = [];
  runtime.onState((event) => events.push(event));
  const pending = await beginReplacement(f);
  let reentered: ReturnType<typeof runtime.revoke> | undefined;
  let recovery: ReturnType<typeof runtime.apply> | undefined;
  let shutdown: ReturnType<typeof runtime.shutdown> | undefined;
  f.duringCleanup(() => {
    reentered = runtime.revoke();
    recovery = runtime.apply(plan(undefined, "recovered"));
    if (mode === "shutdown") shutdown = runtime.shutdown();
  });
  const revoking = runtime.revoke();
  expect(reentered).toBe(revoking);
  expect(pending.replacementSignal.cancelled).toBe(true);
  expect(pending.invocationSignal.cancelled).toBe(true);
  const ctx = await f.primary.promise;
  expect(ctx.cancellation.cancelled).toBe(true);
  ctx.resources.own(f.lateResource);
  ctx.resources.own(f.lateResource);
  f.firstCleanup.resolve(ok);
  let settled = false;
  void revoking.then(() => {
    settled = true;
  });
  await flush();
  expect(settled).toBe(false);
  expect(f.calls).toEqual({ cleanups: 1, late: 1, invocations: 1, cancelled: 1 });
  expect((await pending.replacing).success).toBe(false);
  expect((await pending.invoking).success).toBe(false);
  expect(runtime.metadata()).toEqual([]);
  f.lateCleanup.resolve(ok);
  expect(await revoking).toEqual(ok);
  await finish(f, mode, recovery, shutdown);
  f.replacement.resolve({ kind: "applied", appliedRevision: "next" });
  f.output.resolve({ success: true, data: "late" });
  await flush();
  expect(events.filter(({ state, generation }) => state === "ready" && generation.generationId === pending.original)).toHaveLength(1);
  expect(f.calls.invocations).toBe(mode === "shutdown" ? 1 : 2);
  await runtime.shutdown();
});

test("explicit revoke synchronously cancels a held invocation and never replays it after recovery", async () => {
  const f = fixture();
  const { runtime } = f;
  expect(await runtime.apply(plan())).toEqual(ok);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  const original = runtime.snapshots()[0]?.generation.generationId;
  const held = runtime.invoke(capability, null, request("hold"));
  const cancellation = await f.invoking.promise;
  expect(cancellation.cancelled).toBe(false);
  const revoking = runtime.revoke();
  expect(cancellation.cancelled).toBe(true);
  expect(f.calls.cancelled).toBe(1);
  f.firstCleanup.resolve(ok);
  expect(await revoking).toEqual(ok);
  expect((await held).success).toBe(false);
  expect(await runtime.apply(plan(undefined, "recovered"))).toEqual(ok);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  f.output.resolve({ success: true, data: "late" });
  await flush();
  expect(f.calls.invocations).toBe(1);
  const recovered = runtime.snapshots()[0]?.generation.generationId;
  if (!recovered) throw new Error("Missing recovered generation");
  expect(recovered).not.toBe(original);
  expect(await runtime.invoke(capability, null, request())).toEqual({ success: true, data: recovered });
  expect(f.calls.invocations).toBe(2);
  await runtime.shutdown();
});
