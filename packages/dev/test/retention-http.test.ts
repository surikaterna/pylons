import { test } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parsePluginPackage } from "@pylons/contracts";
import example from "../fixtures/a/package.json" with { type: "json" };
import { startFixtureWorker } from "./fixture-worker.js";
import { origin } from "./harness.js";

const source = (cursor: number) => `// fixture build ${cursor}\n`;
const artifact = (cursor: number) => `/artifacts/${createHash("sha256").update(source(cursor)).digest("hex")}.js`;

test("HTTP worker rolls both windows past four-digit cursors without rewriting evicted artifact URLs", async () => {
  const parsed = parsePluginPackage(example);
  assert(parsed.success);
  const metadata = { name: example.name, version: example.version, definition: parsed.data };
  const worker = await startFixtureWorker([{ metadata, source: source(0) }], origin);
  const get = (path: string) => fetch(`${worker.origin}${path}`, { signal: AbortSignal.timeout(2000) });
  try {
    await worker.publish(
      Array.from({ length: 1024 }, (_, index) => ({ name: example.name, source: source(index + 1) })),
      1024,
    );
    const expired = await get("/changes?after=895");
    assert.equal(expired.status, 410);
    assert.deepEqual(await expired.json(), { code: "cursor-expired" });
    const floor = await get("/changes?after=896");
    assert.equal(floor.status, 200);
    const batch = await floor.json();
    assert.equal(batch.cursor, 1024);
    assert.deepEqual(
      batch.changes.map(({ cursor }: { cursor: number }) => cursor),
      Array.from({ length: 128 }, (_, index) => 897 + index),
    );
    assert.equal((await (await get("/changes?after=1000")).json()).changes.length, 24);
    assert.deepEqual(await (await get("/changes?after=1024")).json(), { cursor: 1024, changes: [] });
    for (const after of ["1025", "01024", "-0", "1.0", "1e3", "%31", "9007199254740992", "1000&after=1000"]) {
      assert.equal((await get(`/changes?after=${after}`)).status, 400, after);
    }
    assert.equal((await get(artifact(976))).status, 404);
    assert.equal(await (await get(artifact(977))).text(), source(977));
    assert.equal(await (await get(artifact(1024))).text(), source(1024));
  } finally {
    await worker.close();
  }
});
