import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { client } from "./client.ts";
import { Workspace } from "./host.ts";
import type { Customers } from "./request.ts";
import { a, b, install, second } from "./save.ts";

type Connect = (host: Customers) => Customers;
type Save = (source: string) => Promise<void>;

async function failures(host: Workspace, api: Customers, save: Save) {
  await assert.rejects(save(b.replace("request.id", "request.missing")), /compile TS2339/);
  assert.deepEqual(await api.renameCustomer({ ...second, expectedRevision: 2 }), { revision: 3 });
  const refused = b
    .replace('version = "B"', 'version = "C"')
    .replace("const registration", `if (trace.length) return { success: false, error: { code: "initialization-failed" } };\n      const registration`);
  await assert.rejects(save(refused), /startup refused/);
  assert.deepEqual(host.trace.slice(-2), ["activate C", "activation-failed"]);
  assert.deepEqual(await api.renameCustomer({ ...second, expectedRevision: 3 }), { revision: 4 });
  assert.deepEqual(host.snapshot(), { id: "one", name: "B/one/3/Bea", revision: 4 });
  assert.deepEqual(
    host.trace.filter((event) => event.startsWith("invoke")),
    ["invoke A: Ada", "invoke A: Bea", "invoke B: B/one/1/Bea", "invoke B: B/one/2/Bea", "invoke B: B/one/3/Bea"],
  );
}

async function replacement(host: Workspace, api: Customers, save: Save) {
  await save(a);
  assert.deepEqual(await api.renameCustomer({ ...second, name: " Ada ", expectedRevision: 0 }), { revision: 1 });
  const gate = host.holdNextResult();
  const stale = api.renameCustomer(second);
  await Promise.race([gate.arrived.promise, stale.then(() => assert.fail("early publication"))]);
  try {
    await save(b);
    assert.deepEqual(host.trace, ["activate A", "invoke A: Ada", "invoke A: Bea", "activate B", "stop A"]);
  } finally {
    gate.release.resolve();
  }
  await assert.rejects(stale, /retired/);
  assert.deepEqual(host.snapshot(), { id: "one", name: "Ada", revision: 1 });
  assert.deepEqual(await api.renameCustomer(second), { revision: 2 });
  assert.deepEqual(host.snapshot(), { id: "one", name: "B/one/1/Bea", revision: 2 });
  await failures(host, api, save);
}

async function timeout(host: Workspace, api: Customers, save: Save) {
  await save(a.replace("registration.data.dispose();", "await new Promise<void>(() => {});"));
  await assert.rejects(save(b), /retirement failed; restart/);
  assert.deepEqual(host.trace, ["activate A", "activate B", "stop A", "cleanup-failed", "stop B"]);
  await assert.rejects(host.open(), /lifecycle unavailable/);
  await assert.rejects(api.renameCustomer({ ...second, expectedRevision: 0 }), /not ready/);
  assert.equal(host.snapshot().revision, 0);
  assert.ok(!host.trace.some((event) => event.startsWith("invoke")));
}

async function trial(connect: Connect, exercise: typeof replacement) {
  // Distinct original URLs also isolate the module cache between direct and client trials.
  const directory = await mkdtemp(join(import.meta.dirname, "save-"));
  const host = new Workspace();
  try {
    await copyFile(new URL("./request.ts", import.meta.url), join(directory, "request.ts"));
    await exercise(host, connect(host), async (source) => {
      await install(host, join(directory, "customer.ts"), source);
    });
  } finally {
    try {
      await host.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  assert.equal(host.trace.at(-1), "stop B");
  return host.trace;
}

async function matrix(connect: Connect) {
  return [await trial(connect, replacement), await trial(connect, timeout)];
}

const expected = await matrix((host) => host);
console.log("direct saves", expected);
assert.deepEqual(await matrix(client), expected);
console.log("client matched source saves, failed compilation/startup and bounded retirement");
