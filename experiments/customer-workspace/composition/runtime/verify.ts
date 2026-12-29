import { deepStrictEqual, equal, ok, rejects } from "node:assert/strict";
import { fromAbortSignal } from "../../../../packages/contracts/src/abort.ts";
import { implementationRef } from "../implementation.ts";
import type { Offer } from "./channel.ts";
import { type Format, install, ref, Trial } from "./fixture.ts";

const active = fromAbortSignal(new AbortController().signal);
const render = (format: Format) => format("order");

async function cold() {
  const trial = new Trial();
  const { runtime, acquire } = await install(trial);
  ok((await runtime.startup()).success);
  equal(runtime.metadata()[0]?.contributions[0]?.id, ref.id);
  await rejects(acquire(implementationRef<Format>("orders.other", ref.version), active), /unknown reference/);
  await rejects(acquire(implementationRef<Format>(ref.id, "1.0.1"), active), /unknown reference/);
  await rejects(acquire(ref, fromAbortSignal(AbortSignal.abort())), /unavailable/);
  trial.allowed = false;
  await rejects(acquire(ref, active), /unavailable/);
  trial.allowed = true;
  trial.deny = true;
  await rejects(acquire(ref, active), /unavailable/);
  deepStrictEqual([trial.loads, trial.starts, trial.calls], [0, 0, 0]);
  ok((await runtime.shutdown()).success);
}

async function concurrent() {
  const trial = new Trial();
  const { runtime, acquire } = await install(trial);
  const controller = new AbortController();
  const [first, second] = await Promise.all([acquire(ref, fromAbortSignal(controller.signal)), acquire(ref, active)]);
  deepStrictEqual([trial.loads, trial.starts, trial.calls, trial.created], [1, 1, 2, 2]);
  const values = [await first.use(render), await second.use(render)];
  deepStrictEqual(values.sort(), ["1:order", "2:order"]);
  const notifications: string[] = [];
  first.onWithdraw(() => notifications.push("cancelled"));
  second.onWithdraw(() => notifications.push("removed"));
  controller.abort();
  first.dispose();
  first.onWithdraw(() => notifications.push("already closed"));
  deepStrictEqual(notifications, ["cancelled", "already closed"]);
  equal(trial.disposed, 1);
  await rejects(first.use(render), /stale lease/);
  const gate = Promise.withResolvers<string>();
  const pending = second.use(() => gate.promise);
  trial.withdraw();
  deepStrictEqual(notifications, ["cancelled", "already closed", "removed"]);
  equal(runtime.snapshots()[0]?.state, "blocked");
  equal(trial.disposed, 2);
  gate.resolve("too late");
  await rejects(pending, /stale lease/);
  await rejects(second.use(render), /stale lease/);
  await rejects(acquire(ref, active), /unavailable/);
  ok((await runtime.shutdown()).success);
  deepStrictEqual([trial.stops, trial.disposed], [1, 2]);
}

async function replacement() {
  const trial = new Trial();
  const { runtime, apply, acquire } = await install(trial);
  const old = await acquire(ref, active);
  const gate = Promise.withResolvers<string>();
  const pending = old.use(() => gate.promise);
  ok((await runtime.revoke()).success);
  equal(trial.disposed, 1);
  ok((await apply()).success);
  const fresh = await acquire(ref, active);
  gate.resolve("old");
  await rejects(pending, /stale lease/);
  await rejects(old.use(render), /stale lease/);
  equal(await fresh.use(render), "2:order");
  ok((await runtime.shutdown()).success);
  await rejects(fresh.use(render), /stale lease/);
  fresh.dispose();
  deepStrictEqual([trial.starts, trial.stops, trial.disposed], [2, 2, 2]);
}

async function interrupted(mode: "abort" | "withdraw" | "deny" | "replace" | "shutdown") {
  const trial = new Trial();
  const { runtime, apply, acquire } = await install(trial);
  const controller = new AbortController();
  let arrived = false;
  trial.beforePublish = async () => {
    arrived = true;
    if (mode === "abort") controller.abort();
    if (mode === "withdraw") trial.withdraw();
    if (mode === "deny") trial.allowed = false;
    if (mode === "shutdown") ok((await runtime.shutdown()).success);
    if (mode === "replace") {
      ok((await runtime.revoke()).success);
      ok((await apply()).success);
      trial.beforePublish = undefined;
      const fresh = await acquire(ref, active);
      equal(await fresh.use(render), "1:order");
    }
  };
  await rejects(acquire(ref, fromAbortSignal(controller.signal)), /stale offer/);
  ok(arrived);
  equal(trial.created, mode === "replace" ? 1 : 0);
  ok((await runtime.shutdown()).success);
  equal(trial.created, trial.disposed);
}

async function cancelled() {
  const trial = new Trial();
  const { runtime, acquire } = await install(trial);
  const controller = new AbortController();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<boolean>();
  trial.provide = async (offer) => {
    ok(offer(trial.make));
    entered.resolve();
    return release.promise;
  };
  const pending = acquire(ref, fromAbortSignal(controller.signal));
  await entered.promise;
  trial.provide = async (offer) => offer(trial.make);
  const other = await acquire(ref, active);
  controller.abort();
  release.resolve(true);
  await rejects(pending, /handshake failed/);
  equal(await other.use(render), "1:order");
  equal(trial.created, 1);
  ok((await runtime.shutdown()).success);
  equal(trial.disposed, 1);
}

async function badOffers() {
  const trial = new Trial();
  const { runtime, acquire } = await install(trial);
  let late: Offer<Format> | undefined;
  let accepted: boolean | undefined;
  trial.provide = async () => true;
  await rejects(acquire(ref, active), /handshake failed/);
  trial.provide = async (offer) => {
    late = offer;
    await Promise.resolve();
    accepted = offer(trial.make);
    return true;
  };
  await rejects(acquire(ref, active), /handshake failed/);
  equal(accepted, false);
  ok(late);
  equal(late(trial.make), false);
  trial.provide = async (offer) => {
    offer(trial.make);
    accepted = offer(trial.make);
    return true;
  };
  await rejects(acquire(ref, active), /handshake failed/);
  equal(accepted, false);
  trial.provide = async (offer) => {
    // @ts-expect-error Untyped provider attempts a malformed offer.
    accepted = offer(42);
    return true;
  };
  await rejects(acquire(ref, active), /handshake failed/);
  equal(accepted, false);
  trial.provide = async (offer) => !offer(trial.make);
  await rejects(acquire(ref, active), /handshake failed/);
  trial.provide = async (offer) => {
    offer(trial.make);
    throw Error("provider failed after staging");
  };
  await rejects(acquire(ref, active), /handshake failed/);
  equal(trial.created, 0);
  ok((await runtime.shutdown()).success);
}

async function reentrantOffer() {
  const trial = new Trial();
  const { runtime, acquire } = await install(trial);
  let nested: Offer<Format> | undefined;
  const accepted: boolean[] = [];
  trial.provide = async (offer) => {
    nested = offer;
    accepted.push(offer(trial.make));
    nested = undefined;
    return true;
  };
  const pending = acquire(ref, {
    onCancel: active.onCancel,
    get cancelled() {
      const attempt = nested;
      nested = undefined;
      if (attempt) accepted.push(attempt(trial.make));
      return false;
    },
  });
  await rejects(pending, /handshake failed/);
  deepStrictEqual(accepted, [false, false]);
  equal(trial.created, 0);
  ok((await runtime.shutdown()).success);
}

async function reentrantUse(phase: "entry" | "output") {
  const trial = new Trial();
  const { runtime, acquire } = await install(trial);
  let close: (() => void) | undefined;
  const lease = await acquire(ref, {
    onCancel: active.onCancel,
    get cancelled() {
      close?.();
      return false;
    },
  });
  let calls = 0;
  if (phase === "entry") close = lease.dispose;
  const pending = lease.use((format) => {
    calls++;
    close = lease.dispose;
    return render(format);
  });
  await rejects(pending, /stale lease/);
  deepStrictEqual([calls, trial.disposed], [phase === "entry" ? 0 : 1, 1]);
  ok((await runtime.shutdown()).success);
}

async function lateSubscription() {
  const trial = new Trial();
  const { runtime, acquire } = await install(trial);
  let removed = 0;
  const pending = acquire(ref, {
    cancelled: false,
    onCancel(listener) {
      if (!trial.created) return active.onCancel(listener);
      trial.withdraw();
      return {
        dispose() {
          removed++;
          listener();
          throw Error("late unsubscribe failed");
        },
      };
    },
  });
  await rejects(pending, /stale lease/);
  ok((await runtime.shutdown()).success);
  deepStrictEqual([trial.created, trial.disposed, removed, trial.failures], [1, 1, 1, 1]);
}

async function cleanupFanout() {
  const trial = new Trial();
  const { runtime, acquire } = await install(trial);
  let removed = 0;
  trial.provide = async (offer) =>
    offer(() => ({
      ...trial.make(),
      dispose() {
        trial.disposed++;
        throw Error("resource failed");
      },
    }));
  const first = await acquire(ref, {
    cancelled: false,
    onCancel(listener) {
      if (!trial.created) return active.onCancel(listener);
      return {
        dispose() {
          removed++;
          listener();
          throw Error("unsubscribe failed");
        },
      };
    },
  });
  trial.provide = async (offer) => offer(trial.make);
  const second = await acquire(ref, active);
  trial.withdraw();
  deepStrictEqual([trial.created, trial.disposed, removed, trial.failures], [2, 2, 1, 2]);
  first.dispose();
  second.dispose();
  ok((await runtime.shutdown()).success);
  deepStrictEqual([trial.disposed, removed, trial.failures], [2, 1, 2]);
}

async function factoryFailures() {
  const trial = new Trial();
  const { runtime, acquire } = await install(trial);
  trial.provide = async (offer) =>
    offer(() => {
      throw Error("factory failed");
    });
  await rejects(acquire(ref, active), /factory failed/);
  trial.provide = async (offer) =>
    offer(() => {
      trial.withdraw();
      return trial.make();
    });
  await rejects(acquire(ref, active), /stale lease/);
  equal(trial.disposed, 1);
  ok((await runtime.shutdown()).success);
}

async function failures() {
  const trial = new Trial();
  const { runtime, acquire } = await install(trial);
  // @ts-expect-error Malformed implementation must still be disposed.
  trial.provide = async (offer) => offer(() => ({ ...trial.make(), implementation: 42 }));
  await rejects(acquire(ref, active), /invalid implementation/);
  equal(trial.disposed, 1);
  trial.provide = async (offer) =>
    offer(() => ({
      ...trial.make(),
      dispose() {
        trial.disposed++;
        throw Error("cleanup failed");
      },
    }));
  const lease = await acquire(ref, active);
  trial.allowed = false;
  await rejects(lease.use(render), /stale lease/);
  lease.dispose();
  ok((await runtime.shutdown()).success);
  deepStrictEqual([trial.disposed, trial.failures], [2, 1]);
  const failed = new Trial();
  failed.failActivation = true;
  const host = await install(failed);
  await rejects(host.acquire(ref, active), /unavailable/);
  equal(failed.calls, 0);
  ok((await host.runtime.shutdown()).success);
}

await cold();
await concurrent();
await replacement();
await cancelled();
for (const mode of ["abort", "withdraw", "deny", "replace", "shutdown"] as const) await interrupted(mode);
await badOffers();
await reentrantOffer();
await reentrantUse("entry");
await reentrantUse("output");
await lateSubscription();
await cleanupFanout();
await factoryFailures();
await failures();
console.log("RC2 composition: cold discovery, guarded offers, cancellation, withdrawal, replacement, shutdown and failure controls passed");
