import assert from "node:assert/strict";
import { activateCaller } from "./caller.ts";
import { OutboundHost } from "./outbound.ts";

type Caller = Awaited<ReturnType<typeof activateCaller>>;
const rename = { id: "one", name: " Ada ", expectedRevision: 0 };
const initial = { id: "one", name: "Original", revision: 0 };
const done = { done: true, value: undefined };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function clean(host: OutboundHost, count: number) {
  assert.equal(host.updates.listeners.size, 0);
  assert.equal(host.updates.acquired, count);
  assert.equal(host.updates.returned, count);
}

async function trial(run: (host: OutboundHost, caller: Caller) => Promise<void>) {
  const host = new OutboundHost();
  await host.install("A");
  try {
    const caller = await activateCaller("editor", host);
    try {
      await run(host, caller);
    } finally {
      await caller.dispose();
    }
  } finally {
    await host.close();
  }
  clean(host, host.updates.acquired);
  console.log(run.name, host.trace);
}

async function revisions(host: OutboundHost, { actions }: Caller) {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  host.duringCall = () => {
    delete host.duringCall;
    entered.resolve();
    return release.promise;
  };
  const feed = actions.watchCustomer();
  const first = feed.next();
  await entered.promise;
  assert.equal(host.updates.listeners.size, 1);
  await actions.renameHost(rename);
  release.resolve();
  assert.deepEqual(await first, { done: false, value: initial });
  assert.deepEqual(await feed.next(), { done: false, value: host.snapshot() });
  const pending = feed.next();
  await assert.rejects(feed.next(), /concurrent/);
  await actions.renamePlugin({ ...rename, name: "Bea", expectedRevision: 1 });
  assert.deepEqual(await pending, { done: false, value: { id: "one", name: "Bea", revision: 2 } });
  const last = feed.next();
  assert.deepEqual(await feed.return(), done);
  assert.deepEqual(await last, done);
  await feed.return();
  clean(host, 1);
  assert.deepEqual(host.trace.slice(2), ["read A", "invoke host", "read A", "invoke A", "read A"]);
}

async function early(host: OutboundHost, { actions }: Caller) {
  const release = Promise.withResolvers<void>();
  host.setup = () => release.promise;
  const feed = actions.watchCustomer();
  const pending = feed.next();
  await feed.return();
  assert.deepEqual(await pending, done);
  clean(host, 0);
  release.resolve();
  await tick();
  await feed.return();
  clean(host, 1);
  assert.deepEqual(await feed.next(), done);
  assert.ok(!host.trace.includes("read A"));
}

async function setupRace(host: OutboundHost, { actions }: Caller) {
  const release = Promise.withResolvers<void>();
  host.setup = () => release.promise;
  const feed = actions.watchCustomer();
  const initialPull = feed.next();
  await actions.renamePlugin(rename);
  release.resolve();
  assert.deepEqual(await initialPull, { done: false, value: { id: "one", name: "Ada", revision: 1 } });
  await feed.return();
  clean(host, 1);

  const delayed = Promise.withResolvers<void>();
  host.setup = () => delayed.promise;
  const stale = actions.watchCustomer();
  const pending = stale.next();
  await host.install("B");
  assert.deepEqual(await pending, done);
  delayed.resolve();
  await tick();
  clean(host, 2);
  assert.deepEqual(host.trace.slice(2), ["invoke A", "read A", "stop A", "start B"]);
}

async function disposal(host: OutboundHost, caller: Caller) {
  const feed = caller.actions.watchCustomer();
  await feed.next();
  const pending = feed.next();
  await caller.dispose();
  assert.deepEqual(await pending, done);
  assert.throws(caller.actions.watchCustomer, /disposed/);
  clean(host, 1);
  const fresh = await activateCaller("editor", host);
  try {
    await fresh.actions.renameHost(rename);
    assert.deepEqual(await feed.next(), done);
    assert.deepEqual(await fresh.actions.watchCustomer().next(), { done: false, value: host.snapshot() });
  } finally {
    await fresh.dispose();
  }
  clean(host, 2);
}

async function revoke(host: OutboundHost, caller: Caller) {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let cancelled = false;
  host.duringCall = (signal) => {
    signal.onCancel(() => {
      cancelled = true;
    });
    entered.resolve();
    return release.promise;
  };
  const feed = caller.actions.watchCustomer();
  const pending = feed.next();
  await entered.promise;
  caller.revoke();
  assert.deepEqual(await pending, done);
  assert.ok(cancelled);
  clean(host, 1);
  release.resolve();
  await tick();
  assert.deepEqual(await feed.next(), done);
  assert.throws(caller.actions.watchCustomer, /revoked/);
}

async function replace(host: OutboundHost, { actions }: Caller) {
  const old = actions.watchCustomer();
  await old.next();
  const pending = old.next();
  await host.install("B");
  assert.deepEqual(await pending, done);
  clean(host, 1);
  await actions.renamePlugin(rename);
  assert.deepEqual(await old.next(), done);
  const fresh = actions.watchCustomer();
  assert.deepEqual(await fresh.next(), { done: false, value: { id: "one", name: "ADA", revision: 1 } });
  await fresh.return();
  clean(host, 2);
  assert.deepEqual(host.trace.slice(2), ["read A", "stop A", "start B", "invoke B", "read B"]);
}

async function setupFailures(host: OutboundHost, { actions }: Caller) {
  for (const reason of [undefined, null, false, 0, "", Error("setup refused")]) {
    host.setup = () => Promise.reject(reason);
    const feed = actions.watchCustomer();
    await assert.rejects(feed.next(), (error: unknown) => {
      if (reason) return error === reason;
      return error instanceof Error && Object.is(error.cause, reason);
    });
    assert.deepEqual(await feed.next(), done);
    assert.deepEqual(await feed.return(), done);
    clean(host, 0);
  }
}

async function failures(host: OutboundHost, { actions }: Caller) {
  let retained: typeof actions.watchCustomer | undefined;
  await assert.rejects(
    activateCaller("failed", host, (consumer) => {
      retained = consumer.watchCustomer;
      assert.throws(retained, /disposed/);
    }),
    /startup refused/,
  );
  assert.ok(retained);
  assert.throws(retained, /disposed/);
  assert.ok(host.trace.includes("dispose failed"));
  host.setup = async () => {
    throw Error("setup refused");
  };
  const failed = actions.watchCustomer();
  await assert.rejects(failed.next(), /setup refused/);
  assert.deepEqual(await failed.next(), done);
  clean(host, 0);
  delete host.setup;
  host.duringCall = async () => {
    throw Error("provider refused");
  };
  await assert.rejects(actions.watchCustomer().next(), /snapshot denied/);
  clean(host, 1);
  delete host.duringCall;
  const fresh = actions.watchCustomer();
  assert.deepEqual(await fresh.next(), { done: false, value: initial });
  await fresh.return();
  clean(host, 2);
}

for (const exercise of [revisions, early, setupRace, disposal, revoke, replace, setupFailures, failures]) await trial(exercise);
