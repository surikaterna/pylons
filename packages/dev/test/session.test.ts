import { test } from "bun:test";
import { strict as assert } from "node:assert";
import { parsePluginPackage } from "@pylons/contracts";
import example from "../fixtures/a/package.json" with { type: "json" };
import { Session } from "../src/session.js";

function session() {
  const parsed = parsePluginPackage(example);
  assert(parsed.success);
  const value = new Session([{ metadata: { name: example.name, version: example.version, definition: parsed.data }, source: "initial" }]);
  const initial = value.catalog().plugins[0]?.build?.id;
  assert(initial);
  return { value, initial };
}

test("artifact retention cap preserves the entire admitted history and last current build", () => {
  const { value, initial } = session();
  for (let index = 1; index < 48; index++) value.report(example.name, `test build ${index}`);
  const full = value.catalog();
  value.report(example.name, "over limit");
  assert.equal(full.cursor, 47);
  assert.equal(value.catalog().cursor, 47);
  assert.deepEqual(value.catalog().plugins[0]?.build, full.plugins[0]?.build);
  assert.equal(value.artifact(initial), "initial");
  assert.deepEqual(value.since(47), { cursor: 47, changes: [] });
  value.report(example.name, "initial");
  assert.equal(value.catalog().plugins[0]?.build?.id, initial);
  assert.equal(value.catalog().cursor, 48);
});

test("change retention cap does not evict prior events even when alternating between known digests", () => {
  const { value } = session();
  for (let index = 1; index <= 128; index++) value.report(example.name, index % 2 === 0 ? "initial" : "another build");
  value.report(example.name, "another build");
  assert.equal(value.catalog().cursor, 128);
  assert.equal(value.since(0)?.changes.length, 128);
  assert.equal(value.since(1)?.changes[0]?.cursor, 2);
  assert.equal(value.since(129), undefined);
});
