import assert from "node:assert/strict";
import { createVersionOwnership } from "@pylons/core";
import { reviewOrder } from "../cli.ts";
import type { Receipt } from "../watchlist.generated.ts";
import { checkManifest, checkOwnerKey } from "./manifest-checks.ts";
import { WatchlistOwner } from "./owner.ts";
import { revision } from "./plan.ts";
import { createSession, watchlistClient } from "./session.ts";

type Session = Awaited<ReturnType<typeof createSession>>;
type Client = ReturnType<typeof watchlistClient>;
const orderId = "ORDER-7";
const order = { orderId };
const missingId = "MISSING";
const missing = { orderId: missingId };

function expectReceipt(label: string, receipt: Receipt, expectedRevision: number, reviewed: boolean | undefined, changed: boolean) {
  const rows = reviewed === undefined ? [] : [{ orderId, reviewed }];
  assert.deepEqual(receipt, { schemaVersion: 1, revision: expectedRevision, changed, state: { rows } });
  console.log(label, JSON.stringify(receipt));
}

async function start(session: Session, tenantId: string, expected: Awaited<ReturnType<typeof checkManifest>>) {
  const { runtime } = session;
  assert.deepEqual(await runtime.refresh(), { success: true, data: undefined });
  const client = watchlistClient(session);
  assert.deepEqual(await client.raw({ kind: "command", name: "watch", input: order }), { success: false, error: { code: "unavailable" } });
  assert.deepEqual(await runtime.startup(), { success: true, data: undefined });
  const ready = runtime.snapshots().find((snapshot) => snapshot.state === "ready");
  assert.ok(ready);
  assert.deepEqual(ready.generation.definition, expected.definition);
  assert.equal(ready.generation.appliedRevision, revision);
  assert.equal(ready.generation.scope.tenantId, tenantId);
  console.log("ready", JSON.stringify(ready));
  checkOwnerKey(ready.generation, expected.slot);
  return client;
}

async function rejectBadCalls({ raw }: Client) {
  const invalid = { success: false, error: { code: "invalid-input" } };
  const denied = { success: false, error: { code: "denied" } };
  assert.deepEqual(await raw({ kind: "command", name: "watch", input: {} }), invalid);
  assert.deepEqual(await raw({ kind: "command", name: "watch", input: { orderId: "bad id" } }), invalid);
  assert.deepEqual(await raw({ kind: "command", name: "watch", input: { orderId: 7 } }), invalid);
  assert.deepEqual(await raw({ kind: "command", name: "watch", input: orderId }), invalid);
  assert.deepEqual(await raw({ kind: "command", name: "markReviewed", input: order }), invalid);
  assert.deepEqual(await raw({ kind: "command", name: "unwatch", input: { ...order, tenantId: "tenant-b" } }), invalid);
  assert.deepEqual(await raw({ kind: "command", name: "orders.closed", input: order }), invalid);
  assert.deepEqual(await raw({ kind: "command", name: "removeAll", input: order }), invalid);
  assert.deepEqual(await raw({ kind: "event", name: "orders.closed", input: order }), denied);
  assert.deepEqual(await raw({ kind: "command", name: "unwatch", input: order }, "outsider"), denied);
  console.log("malformed input and unauthorized calls rejected");
}

async function exercise(a: Client, b: Client) {
  expectReceipt("empty missing review", await a.call("markReviewed", missingId), 0, undefined, false);
  const { watched, repeated, reviewed } = await reviewOrder(a.call, orderId);
  expectReceipt("watch", watched, 1, false, true);
  expectReceipt("duplicate watch", repeated, 1, false, false);
  expectReceipt("mark reviewed", reviewed, 2, true, true);
  expectReceipt("tenant B starts empty with same ID", await b.call("markReviewed", orderId), 0, undefined, false);
  expectReceipt("tenant B watches same ID", await b.call("watch", order), 1, false, true);
  await rejectBadCalls(a);
  expectReceipt("missing review / no mutation from denied calls", await a.call("markReviewed", missingId), 2, true, false);
  expectReceipt("missing unwatch", await a.call("unwatch", missing), 2, true, false);
  expectReceipt("missing close", await a.deliver("orders.closed", missing), 2, true, false);
  expectReceipt("close via trusted feed (no views)", await a.deliver("orders.closed", order), 3, undefined, true);
  expectReceipt("tenant B unchanged by tenant A close", await b.call("watch", order), 1, false, false);
  expectReceipt("unwatch", await b.call("unwatch", order), 2, undefined, true);
  expectReceipt("not watched after removal", await b.call("unwatch", order), 2, undefined, false);
}

async function stop(session: Session) {
  assert.deepEqual(await session.runtime.shutdown(), { success: true, data: undefined });
  assert.deepEqual(session.cleanup(), { providers: 1, timers: 0 });
  assert.deepEqual(session.diagnostics, []);
  const result = await watchlistClient(session).raw({ kind: "command", name: "watch", input: order });
  assert.deepEqual(result, { success: false, error: { code: "cancelled" } });
  console.log("shutdown", JSON.stringify({ ...session.cleanup(), laterCall: result }));
}

const expected = await checkManifest();
const owner = new WatchlistOwner();
const versions = createVersionOwnership();
const sessions = await Promise.all([createSession(owner, versions, "tenant-a"), createSession(owner, versions, "tenant-b")]);
const failures: unknown[] = [];
try {
  const [a, b] = await Promise.all([start(sessions[0], "tenant-a", expected), start(sessions[1], "tenant-b", expected)]);
  await exercise(a, b);
} catch (error) {
  failures.push(error);
}
const stopped = await Promise.allSettled(sessions.map(stop));
owner.clear();
for (const result of stopped) {
  if (result.status === "rejected") failures.push(result.reason);
}
if (failures.length > 0) throw new AggregateError(failures, "Watchlist walkthrough failed");
