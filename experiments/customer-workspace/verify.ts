import assert from "node:assert/strict";
import { client } from "./client.ts";
import { Workspace } from "./host.ts";
import type { Ack, Customers } from "./request.ts";

const first = { id: "one", name: " Ada ", expectedRevision: 0 };
const second = { id: "one", name: " Bea ", expectedRevision: 1 };
type Connect = (workspace: Customers) => Customers;

async function held(host: Workspace, api: Customers, reason: RegExp, change: () => void | Promise<void>) {
  const gate = host.holdNextResult();
  const call = api.renameCustomer(second);
  await Promise.race([gate.arrived.promise, call.then(() => assert.fail("published before release"))]);
  try {
    await change();
  } finally {
    gate.release.resolve();
  }
  await assert.rejects(call, reason);
}

async function replacement(host: Workspace, api: Customers) {
  await held(host, api, /retired/, async () => {
    await host.replace();
    assert.deepEqual(host.trace, ["start A", "invoke A", "invoke A", "stop A", "start B"]);
  });
  assert.deepEqual(host.snapshot(), { id: "one", name: "Ada", revision: 1 });
  const ack: Ack = await api.renameCustomer(second);
  assert.deepEqual(ack, { revision: 2 });
  await assert.rejects(api.renameCustomer(second), /conflict/);
  assert.deepEqual(host.snapshot(), { id: "one", name: "BEA", revision: 2 });
  assert.deepEqual(host.trace, ["start A", "invoke A", "invoke A", "stop A", "start B", "invoke B"]);
}

async function conflict(host: Workspace, api: Customers) {
  await held(host, api, /conflict/, async () => {
    assert.deepEqual(await api.renameCustomer({ ...second, name: "Winner" }), { revision: 2 });
  });
  assert.deepEqual(host.snapshot(), { id: "one", name: "Winner", revision: 2 });
  assert.deepEqual(host.trace, ["start A", "invoke A", "invoke A", "invoke A"]);
}

async function lostAck(connect: Connect) {
  const host = new Workspace();
  await host.open();
  let attempts = 0;
  try {
    const api = connect({
      async renameCustomer(input) {
        attempts++;
        await host.renameCustomer(input);
        throw Error("lost acknowledgement");
      },
    });
    await assert.rejects(api.renameCustomer(first), /lost acknowledgement/);
    assert.equal(attempts, 1);
    assert.deepEqual(host.snapshot(), { id: "one", name: "Ada", revision: 1 });
    assert.deepEqual(host.trace, ["start A", "invoke A"]);
  } finally {
    await host.close();
  }
  return host.trace;
}

async function trial(connect: Connect, exercise: (host: Workspace, api: Customers) => Promise<void>) {
  const host = new Workspace();
  await host.open();
  try {
    const api = connect(host);
    assert.equal(await Promise.resolve(api), api);
    assert.deepEqual(host.trace, ["start A"]);
    assert.deepEqual(await api.renameCustomer(first), { revision: 1 });
    assert.deepEqual(host.snapshot(), { id: "one", name: "Ada", revision: 1 });
    await exercise(host, api);
  } finally {
    await host.close();
  }
  return host.trace;
}

async function matrix(connect: Connect) {
  const traces = [await trial(connect, replacement), await trial(connect, conflict), await lostAck(connect)];
  const fences = {
    disposed: (host: Workspace) => host.caller.abort(),
    revoked: (host: Workspace) => host.grant.abort(),
    expired: (host: Workspace) => {
      host.now = 100;
    },
    denied: (host: Workspace) => {
      host.allowed = false;
    },
  };
  for (const [reason, invalidate] of Object.entries(fences)) {
    const trace = await trial(connect, async (host, api) => {
      await held(host, api, new RegExp(reason), () => invalidate(host));
      await assert.rejects(api.renameCustomer(second), reason === "denied" ? /guard: (denied|unavailable)/ : new RegExp(reason));
      assert.deepEqual(host.snapshot(), { id: "one", name: "Ada", revision: 1 });
      assert.deepEqual(
        host.trace.filter((event) => event.startsWith("invoke")),
        ["invoke A", "invoke A"],
      );
    });
    traces.push(trace);
  }
  return traces;
}

const direct = await matrix((host) => host);
console.log("direct", direct);
const candidate = await matrix(client);
assert.deepEqual(candidate, direct);
console.log("client matched all seven direct trials");
