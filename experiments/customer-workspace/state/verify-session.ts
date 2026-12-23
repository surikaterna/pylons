import { CustomerSession, type Scope } from "./session.ts";
import { barrier, check, clean, expectSelection } from "./verification.ts";

const a: Scope = {
  tenant: "A",
  incarnation: Symbol("A"),
  workspace: "customers",
  logicalOwner: "chooser",
  schema: 1,
};

async function rejects(operation: Promise<unknown>, message: string) {
  const error = await operation.catch((reason: unknown) => reason);
  check(error instanceof Error && error.message === message, `expected ${message}`);
}

async function compatibleRestart() {
  const host = new CustomerSession();
  const old = await host.replace(a);
  old.chooser.setFilter("Ada");
  old.chooser.select(2);
  const reader = old.details();
  await expectSelection(reader.next(), 2, 1);
  const waiting = reader.next();
  const next = await host.replace({ ...a });
  check((await waiting).done === true, "waiting reader survived");
  check((await old.details().next()).done === true, "old factory reconnected");
  clean(old, 1);
  clean(next, 0);
  check(next.chooser.filter === "", "retained local text");
  const left = next.details();
  const right = next.details();
  check(!("select" in left) && !("chooser" in left), "reader has authority");
  await expectSelection(left.next(), 2, 1);
  await expectSelection(right.next(), 2, 1);
  await left.return();
  await left.return();
  next.chooser.select(2);
  next.chooser.select(1);
  await expectSelection(right.next(), 1, 2);
  await expectSelection(next.details().next(), 1, 2);
  host.close();
  host.close();
  clean(next, 3);
}

async function isolation() {
  const host = new CustomerSession();
  const sibling = new CustomerSession();
  const other = await sibling.replace({ ...a, workspace: "other" });
  other.chooser.select(2);
  const original = await host.replace(a);
  const delayed = barrier();
  const stale = original.chooser.selectAfter(2, delayed.hold());
  original.chooser.select(2);
  const b = await host.replace({ ...a, tenant: "B", incarnation: Symbol("B") });
  await expectSelection(b.details().next(), 1, 0);
  b.chooser.select(2);
  const back = { ...a, incarnation: Symbol("A") };
  let current = await host.replace(back);
  delayed.release();
  await rejects(stale, "chooser disposed");
  await expectSelection(current.details().next(), 1, 0);
  for (const change of [{ incarnation: Symbol("A") }, { workspace: "other" }, { logicalOwner: "new" }, { schema: 2 }]) {
    current.chooser.select(2);
    current = await host.replace({ ...back, ...change });
    await expectSelection(current.details().next(), 1, 0);
    current = await host.replace(back);
  }
  host.close();
  await expectSelection(other.details().next(), 2, 1);
  sibling.close();
}

async function delayedOperations() {
  const host = new CustomerSession();
  const sample = barrier();
  const retire = barrier();
  const old = await host.replace(a, { probe: { sample: sample.hold } });
  const pending = old.details().next();
  await sample.entered;
  const stale = old.chooser.selectAfter(2, sample.hold());
  const replacing = host.replace(a, {
    async retire() {
      await retire.hold();
      return true;
    },
  });
  await retire.entered;
  check((await pending).done === true, "retirement waited for sample");
  await rejects(old.chooser.selectAfter(2, Promise.resolve()), "chooser disposed");
  await rejects(host.replace(a), "replacement pending");
  clean(old, 1);
  retire.release();
  const fresh = await replacing;
  sample.release();
  await rejects(stale, "chooser disposed");
  await expectSelection(fresh.details().next(), 1, 0);
  host.close();
}

async function lateCleanupFailure(retireFirst: boolean) {
  const host = new CustomerSession();
  const setup = barrier();
  const retire = barrier();
  const returned = Promise.withResolvers<void>();
  const cleanup = Error("late detach failed");
  const old = await host.replace(a, {
    probe: {
      setup: setup.hold,
      returned() {
        returned.resolve();
        throw cleanup;
      },
    },
  });
  const reader = old.details();
  const pending = reader.next();
  await setup.entered;
  const replacing = host.replace(a, {
    async retire() {
      await retire.hold();
      return true;
    },
  });
  await retire.entered;
  check((await pending).done === true, "retirement stranded setup reader");
  clean(old, 0);
  if (retireFirst) {
    retire.release();
    await retire.hold();
    await rejects(host.replace(a), "replacement pending");
  }
  setup.release();
  await returned.promise;
  retire.release();
  const error = await replacing.catch((reason: unknown) => reason);
  if (!(error instanceof AggregateError)) throw Error("late cleanup did not block publication");
  check(error.errors.length === 1 && error.errors[0] === cleanup, "lost late failure");
  await rejects(host.replace(a), "session closed");
  await reader.return();
  host.close();
  clean(old, 1);
}

async function staging() {
  const host = new CustomerSession();
  const live = await host.replace(a);
  const reader = live.details();
  await expectSelection(reader.next(), 1, 0);
  const pending = reader.next();
  await rejects(host.replace(a, { stage: async () => false }), "staging failed");
  live.chooser.select(2);
  await expectSelection(pending, 2, 1);
  const last = reader.next();
  await rejects(host.replace(a, { retire: async () => false }), "retirement uncertain");
  check((await last).done === true, "ambiguous retirement left reader");
  await rejects(live.chooser.selectAfter(1, Promise.resolve()), "chooser disposed");
  await rejects(host.replace(a), "session closed");
  clean(live, 1);
}

async function closeDuringTransition(phase: "stage" | "retire") {
  const host = new CustomerSession();
  const old = await host.replace(a);
  const gate = barrier();
  const pending = host.replace(a, {
    async [phase]() {
      await gate.hold();
      return true;
    },
  });
  await gate.entered;
  host.close();
  gate.release();
  await rejects(pending, "session closed");
  check((await old.details().next()).done === true, "resurrected reader");
}

async function reentrantClose(fail: boolean) {
  const host = new CustomerSession();
  const old = await host.replace(a, {
    probe: {
      returned() {
        host.close();
        if (fail) throw Error("detach failed");
      },
    },
  });
  const first = old.details();
  const second = old.details();
  await expectSelection(first.next(), 1, 0);
  await expectSelection(second.next(), 1, 0);
  const pending = second.next();
  await rejects(host.replace(a), fail ? "reader retirement failed" : "session closed");
  check((await pending).done === true, "sibling stranded");
  clean(old, 2);
  await rejects(host.replace(a), "session closed");
}

await compatibleRestart();
await isolation();
await delayedOperations();
await lateCleanupFailure(false);
await lateCleanupFailure(true);
await staging();
await closeDuringTransition("stage");
await closeDuringTransition("retire");
await reentrantClose(false);
await reentrantClose(true);
