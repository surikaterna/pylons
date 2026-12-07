import { expect, test } from "bun:test";
import type { CleanupFailure, ConfigReplacement, Result, RuntimeSnapshot } from "@pylons/contracts";
import { capability, deferred, extension, flush, type Hooks, harness, plan, request, signal } from "./fixtures.js";

type Route = "late policy denial" | "explicit revoke";
type Completion = "settles" | "fails" | "times out during shutdown";
const ok = { success: true, data: undefined } satisfies Result<undefined, never>;
const failed = { success: false, error: { code: "cleanup-failed" } } satisfies Result<never, CleanupFailure>;
const candidate = (revision: string, value: number) => plan([{ id: "base", entries: [extension()], value }], revision);
const routes: Route[] = ["late policy denial", "explicit revoke"];
const completions: Completion[] = ["settles", "fails", "times out during shutdown"];

function barriers() {
  const cleanup = deferred<Result<undefined, CleanupFailure>>();
  const cleanupEntered = deferred<void>();
  const replacement = deferred<ConfigReplacement>();
  const replaceEntered = deferred<void>();
  const invocation = deferred<void>();
  const invokeEntered = deferred<void>();
  let observed: (() => void) | undefined;
  return {
    cleanup,
    cleanupEntered,
    replacement,
    replaceEntered,
    invocation,
    invokeEntered,
    onCleanup: (callback: () => void) => {
      observed = callback;
    },
    announceCleanup: () => {
      observed?.();
      cleanupEntered.resolve();
    },
  };
}

function activation(b: ReturnType<typeof barriers>): NonNullable<Hooks["activate"]> {
  let instances = 0;
  return async (ctx) => {
    const instance = ++instances;
    ctx.providers.register(capability, {
      async invoke(_input, context) {
        if (context.hostContext === "hold") {
          b.invokeEntered.resolve();
          await b.invocation.promise;
        }
        return { success: true, data: instance };
      },
    });
    return {
      success: true,
      data: {
        async cleanup() {
          if (instance !== 1) return ok;
          b.announceCleanup();
          return b.cleanup.promise;
        },
        async replaceConfiguration() {
          b.replaceEntered.resolve();
          return b.replacement.promise;
        },
      },
    };
  };
}

function retirementFixture(route: Route) {
  const b = barriers();
  const initial = candidate("A", 1);
  const recovered = candidate("C", 3);
  let denied = false;
  let recoveryChecks = 0;
  const h = harness(initial, {
    activate: activation(b),
    async policy({ selection }) {
      if (selection === recovered.inventory.installations[0]) {
        recoveryChecks++;
        return { kind: "allow" };
      }
      return denied ? { kind: "deny", code: "untrusted" } : { kind: "allow" };
    },
  });
  async function retire() {
    const retirement = route === "explicit revoke" ? h.runtime.revoke() : h.runtime.apply(candidate("B", 2));
    if (route === "late policy denial") {
      await b.replaceEntered.promise;
      denied = true;
      b.replacement.resolve({ kind: "applied", appliedRevision: "B" });
    }
    await b.cleanupEntered.promise;
    return { retirement, recovery: h.runtime.apply(recovered) };
  }
  return { ...h, ...b, initial, retire, recoveryChecks: () => recoveryChecks };
}

type Fixture = ReturnType<typeof retirementFixture>;

async function expectFenced(f: Fixture, route: Route, prior: readonly RuntimeSnapshot[]) {
  const { runtime } = f;
  await flush();
  expect(f.recoveryChecks()).toBe(0);
  expect(f.counts().activations).toBe(1);
  expect(f.clock.pending).toBe(1);
  expect(runtime.metadata()).toEqual([]);
  expect((await runtime.demand(capability, signal())).success).toBe(false);
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  if (route === "late policy denial") expect(runtime.snapshots()).toEqual(prior);
  else expect(runtime.snapshots()[0]?.state).toBe("denied");
}

async function expectRecovery(f: Fixture, queued: Promise<unknown>, completion: "settles" | "fails") {
  const { runtime } = f;
  f.cleanup.resolve(completion === "settles" ? ok : failed);
  expect(await queued).toEqual(ok);
  expect(f.recoveryChecks()).toBe(1);
  expect(runtime.snapshots()[0]?.generation.desiredRevision).toBe("C");
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  expect(f.counts().activations).toBe(2);
  expect(await runtime.invoke(capability, null, request())).toEqual({ success: true, data: 2 });
  expect(await runtime.shutdown()).toEqual(completion === "settles" ? ok : failed);
}

for (const route of routes) {
  test.each(completions)(`${route}: acquired cleanup %s before recovery or shutdown returns`, async (completion) => {
    const f = retirementFixture(route);
    const { runtime } = f;
    let cleanups = 0;
    let closing: ReturnType<typeof runtime.shutdown> | undefined;
    let shutdownFinished = false;
    f.onCleanup(() => {
      cleanups++;
      if (completion !== "times out during shutdown") return;
      closing = runtime.shutdown();
      void closing.then(() => {
        shutdownFinished = true;
      });
    });
    try {
      expect(await runtime.apply(f.initial)).toEqual(ok);
      expect(await runtime.demand(capability, signal())).toEqual(ok);
      const prior = runtime.snapshots();
      const held = runtime.invoke(capability, null, request("hold"));
      await f.invokeEntered.promise;
      const { retirement, recovery } = await f.retire();
      expect((await held).success).toBe(false);
      if (completion === "times out during shutdown") {
        await flush();
        expect(shutdownFinished).toBe(false);
        expect(closing).toBe(runtime.shutdown());
        expect(f.counts().activations).toBe(1);
        expect(f.recoveryChecks()).toBe(0);
        f.clock.advance(100);
        expect(await closing).toEqual(failed);
        expect(await retirement).toEqual(route === "explicit revoke" ? failed : { success: false, error: { code: "closed" } });
        expect(await recovery).toEqual({ success: false, error: { code: "closed" } });
      } else {
        await expectFenced(f, route, prior);
        await expectRecovery(f, recovery, completion);
        expect(await retirement).toEqual(route === "explicit revoke" && completion === "fails" ? failed : ok);
      }
      expect(cleanups).toBe(1);
      expect(f.clock.pending).toBe(0);
    } finally {
      f.invocation.resolve();
      f.cleanup.resolve(ok);
      await runtime.shutdown();
    }
  });
}
