import assert from "node:assert/strict";
import { activateCaller } from "./caller.ts";
import { OutboundHost } from "./outbound.ts";
import type { Ack } from "./request.ts";

const first = { id: "one", name: " Ada ", expectedRevision: 0 };
const second = { id: "one", name: " Bea ", expectedRevision: 1 };
const initial = { id: "one", name: "Original", revision: 0 };
type Caller = Awaited<ReturnType<typeof activateCaller>>;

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
  assert.equal(host.trace.filter((entry) => entry === "dispose editor").length, host.trace.filter((entry) => entry === "activate editor").length);
  console.log(run.name, host.trace);
}

async function held(host: OutboundHost, send: () => Promise<Ack>, change: () => Promise<void>, reason: RegExp) {
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  host.beforeCommit = () => {
    delete host.beforeCommit;
    arrived.resolve();
    return release.promise;
  };
  const call = send();
  try {
    await Promise.race([arrived.promise, call.then(() => assert.fail("published before release"))]);
    await change();
  } finally {
    release.resolve();
  }
  await assert.rejects(call, reason);
}

async function replacement(host: OutboundHost, { actions }: Caller) {
  const retained = actions.plugin;
  assert.deepEqual(await actions.renameHost(first), { revision: 1 });
  await held(
    host,
    () => actions.renamePlugin(second),
    () => host.install("B"),
    /retired/,
  );
  assert.deepEqual(host.snapshot(), { id: "one", name: "host/Ada", revision: 1 });
  assert.deepEqual(host.trace, ["start A", "activate editor", "invoke host", "invoke A", "stop A", "start B"]);
  assert.equal(retained, actions.plugin);
  assert.deepEqual(await retained.renameCustomer(second), { revision: 2 });
  assert.deepEqual(host.snapshot(), { id: "one", name: "BEA", revision: 2 });
  assert.deepEqual(host.trace.slice(6), ["invoke B"]);
}

async function disposal(host: OutboundHost, caller: Caller) {
  const sibling = await activateCaller("reviewer", host);
  try {
    await held(host, () => caller.actions.renamePlugin(first), caller.dispose, /disposed/);
    assert.deepEqual(host.snapshot(), initial);
    const fresh = await activateCaller("editor", host);
    try {
      await assert.rejects(caller.actions.host.renameCustomer(first), /disposed/);
      await assert.rejects(caller.actions.plugin.renameCustomer(first), /disposed/);
      assert.deepEqual(await sibling.actions.renameHost(first), { revision: 1 });
      assert.deepEqual(await fresh.actions.renamePlugin(second), { revision: 2 });
      assert.deepEqual(host.snapshot(), { id: "one", name: "Bea", revision: 2 });
      assert.deepEqual(
        host.trace.filter((entry) => entry.startsWith("invoke")),
        ["invoke A", "invoke host", "invoke A"],
      );
    } finally {
      await fresh.dispose();
    }
  } finally {
    await sibling.dispose();
  }
}

async function cancellation(host: OutboundHost, caller: Caller, send: () => Promise<Ack>) {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let cancelled = false;
  host.duringCall = async (signal) => {
    const subscription = signal.onCancel(() => {
      cancelled = true;
    });
    entered.resolve();
    await release.promise;
    subscription.dispose();
  };
  const call = send();
  const rejected = assert.rejects(call, /guard: (cancelled|unavailable)/);
  try {
    await Promise.race([entered.promise, rejected.then(() => assert.fail("never entered"))]);
    await caller.dispose();
    assert.ok(cancelled);
    await rejected;
  } finally {
    release.resolve();
  }
  assert.deepEqual(host.snapshot(), initial);
  await assert.rejects(send(), /disposed/);
}

async function cancelHost(host: OutboundHost, caller: Caller) {
  await cancellation(host, caller, () => caller.actions.renameHost(first));
}

async function cancelPlugin(host: OutboundHost, caller: Caller) {
  await cancellation(host, caller, () => caller.actions.renamePlugin(first));
}

async function revoked(host: OutboundHost, caller: Caller) {
  const sibling = await activateCaller("reviewer", host);
  try {
    await held(
      host,
      () => caller.actions.renameHost(first),
      async () => caller.revoke(),
      /revoked/,
    );
    await assert.rejects(caller.actions.renamePlugin(first), /revoked/);
    await assert.rejects(caller.actions.renameHost(first), /revoked/);
    assert.deepEqual(host.snapshot(), initial);
    assert.deepEqual(await sibling.actions.renamePlugin(first), { revision: 1 });
    assert.deepEqual(host.trace.slice(3), ["invoke host", "invoke A"]);
  } finally {
    await sibling.dispose();
  }
}

async function conflict(host: OutboundHost, { actions }: Caller) {
  const send = () => actions.renameHost(first);
  await held(
    host,
    send,
    async () => {
      assert.deepEqual(await actions.renamePlugin(first), { revision: 1 });
    },
    /conflict/,
  );
  assert.deepEqual(host.snapshot(), { id: "one", name: "Ada", revision: 1 });
}

async function noReplay(host: OutboundHost, { actions }: Caller) {
  host.loseAck = true;
  await assert.rejects(actions.renamePlugin(first), /lost acknowledgement/);
  assert.equal(host.attempts, 1);
  assert.deepEqual(host.snapshot(), { id: "one", name: "Ada", revision: 1 });
  await assert.rejects(actions.renameHost(second), /lost acknowledgement/);
  assert.equal(host.attempts, 2);
  assert.deepEqual(host.snapshot(), { id: "one", name: "host/Bea", revision: 2 });
  assert.deepEqual(host.trace.slice(2), ["invoke A", "invoke host"]);
}

for (const exercise of [replacement, disposal, cancelHost, cancelPlugin, revoked, conflict, noReplay]) await trial(exercise);
