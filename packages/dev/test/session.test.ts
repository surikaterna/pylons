import { test } from "bun:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { parsePluginPackage } from "@pylons/contracts";
import example from "../fixtures/a/package.json" with { type: "json" };
import sibling from "../fixtures/b/package.json" with { type: "json" };
import { artifactLimit, type Publication, Session } from "../src/session.js";

function publication(input: typeof example | typeof sibling, source: string): Publication {
  const parsed = parsePluginPackage(input);
  assert(parsed.success);
  return { metadata: { name: input.name, version: input.version, definition: parsed.data }, source };
}

const digest = (source: string) => createHash("sha256").update(source).digest("hex");
const body = (index: number) => String(index).padEnd(artifactLimit, " ");

function changes(session: Session, after: number) {
  const result = session.since(after);
  assert.equal(typeof result, "object");
  assert(typeof result !== "string");
  return result;
}

test("rolling body cap pins idle shared current bytes and evicts the oldest noncurrent bodies", () => {
  const session = new Session([publication(example, "shared"), publication(sibling, "shared")]);
  const idle = session.catalog().plugins[1];
  for (let index = 1; index <= 47; index++) session.report(example.name, body(index));
  assert.equal(changes(session, 0).changes.filter(({ build }) => session.artifact(build.id) !== undefined).length, 47);
  assert.equal(session.artifact(digest("shared")), "shared");

  session.report(example.name, body(48));
  assert.equal(session.catalog().cursor, 48);
  assert.equal(session.artifact(digest(body(1))), undefined);
  const retained = changes(session, 0).changes.flatMap(({ build }) => session.artifact(build.id) ?? []);
  assert.equal(retained.length, 47);
  assert.equal(
    retained.reduce((sum, source) => sum + Buffer.byteLength(source), 6),
    47 * artifactLimit + 6,
  );
  assert.deepEqual(session.catalog().plugins[1], idle);

  session.report(example.name, "shared"); // Revert reuses the idle body's digest without consuming a body.
  session.report(example.name, null);
  session.report(example.name, "shared");
  assert.equal(session.catalog().cursor, 49);
  assert.equal(idle?.build?.publishedAt, 0);
  assert.deepEqual(session.catalog().plugins[0]?.build, { ...idle?.build, publishedAt: 49 });
  assert.equal(session.catalog().plugins[0]?.attempts, 52);
  assert.equal(session.artifact(digest(body(2))), body(2));
  session.report(example.name, body(1)); // A revert to already-evicted bytes republishes the exact body.
  assert.equal(session.catalog().cursor, 50);
  assert.equal(session.catalog().plugins[0]?.build?.publishedAt, 50);
  assert.equal(session.artifact(digest(body(1))), body(1));
  assert.equal(session.artifact(digest(body(2))), undefined);
});

test("rolling feed keeps exactly the last 128 changes after 1024 changed publications", () => {
  const session = new Session([publication(example, "initial")]);
  const save = (index: number) => session.report(example.name, index % 2 === 0 ? "initial" : "another build");
  for (let index = 1; index <= 128; index++) save(index);
  assert.equal(changes(session, 0).changes.length, 128);
  save(129);
  assert.equal(session.since(0), "cursor-expired");
  assert.equal(changes(session, 1).changes[0]?.cursor, 2);

  for (let index = 130; index <= 1024; index++) save(index);
  assert.equal(session.since(895), "cursor-expired");
  assert.deepEqual(
    changes(session, 896).changes.map(({ cursor }) => cursor),
    Array.from({ length: 128 }, (_, index) => 897 + index),
  );
  assert.equal(changes(session, 1000).changes.length, 24);
  assert.deepEqual(changes(session, 1024), { cursor: 1024, changes: [] });
  assert.equal(session.since(1025), "invalid-cursor");
  assert.equal(session.catalog().plugins[0]?.attempts, 1025);
  assert.equal(session.artifact(digest("initial")), "initial");
  assert.equal(session.artifact(digest("another build")), "another build");
});
