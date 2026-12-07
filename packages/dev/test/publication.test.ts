import { test } from "bun:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { init, parse } from "es-module-lexer";
import { object } from "../src/plugins.js";
import { command, origin, scratch, until, withHost } from "./harness.js";

async function get(base: string, path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${base}${path}`, { signal: AbortSignal.timeout(1500), ...init });
}

function plugin(row: unknown) {
  assert(object(row) && typeof row.name === "string" && typeof row.attempts === "number" && object(row.build));
  assert(typeof row.build.id === "string" && typeof row.build.url === "string" && typeof row.build.bytes === "number");
  return { name: row.name, attempts: row.attempts, build: { id: row.build.id, url: row.build.url, bytes: row.build.bytes } };
}

async function catalog(base: string) {
  const response = await get(base, "/catalog");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const data: unknown = await response.json();
  assert(object(data) && Array.isArray(data.plugins) && typeof data.cursor === "number");
  const [a, b, c] = data.plugins.map(plugin);
  assert(data.plugins.length === 3 && a && b && c);
  assert.deepEqual([a.name, b.name, c.name], ["@pylons-dev-fixture/a", "@pylons-dev-fixture/b", "@pylons-dev-fixture/c"]);
  return { a, b, c, cursor: data.cursor };
}

async function artifact(base: string, build: ReturnType<typeof plugin>["build"]): Promise<string> {
  const response = await get(base, build.url, { headers: { Origin: origin } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(response.headers.get("ETag"), `"${build.id}"`);
  assert.match(response.headers.get("Cache-Control") ?? "", /immutable/);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.length, build.bytes);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), build.id);
  const text = bytes.toString("utf8");
  await init;
  const [imports, exports] = parse(text);
  assert.deepEqual(imports, []);
  assert.deepEqual(
    exports.map(({ n }) => n),
    ["factory"],
  );
  return text;
}

function originalSource(text: string, basename: string): string {
  const encoded = /sourceMappingURL=data:application\/json[^,]*,([A-Za-z0-9+/=]+)\s*$/.exec(text)?.[1];
  assert(encoded, "inline map");
  const map: unknown = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  assert(object(map) && Array.isArray(map.sources) && Array.isArray(map.sourcesContent) && typeof map.mappings === "string" && map.mappings.length);
  const index = map.sources.indexOf(`pylons-source:///@pylons-dev-fixture/b/src/${basename}`);
  const source: unknown = map.sourcesContent[index];
  assert(typeof source === "string", `original source not in map: ${basename}`);
  return source;
}

async function changes(base: string, after: number) {
  const response = await get(base, `/changes?after=${after}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  return await response.json();
}

async function saveAndCheck(root: string, base: string): Promise<void> {
  const before = await catalog(base);
  assert.equal(before.cursor, 0);
  assert.deepEqual([before.a.attempts, before.b.attempts, before.c.attempts], [1, 1, 1]);
  await Promise.all([artifact(base, before.a.build), artifact(base, before.c.build)]);
  const old = await artifact(base, before.b.build);
  const file = join(root, "b/src/format.ts");
  const first = await Bun.file(file).text();
  assert.equal(originalSource(old, "format.ts"), first);
  assert.match(originalSource(old, "factory.ts"), /export async function factory/);
  const second = first.replace("b:first", "b:second");
  await Bun.write(file, second);
  await until(async () => (await catalog(base)).cursor === 1);
  const after = await catalog(base);
  assert.deepEqual([after.a, after.c], [before.a, before.c]);
  assert.equal(after.b.attempts, 2);
  assert.notEqual(after.b.build.id, before.b.build.id);
  assert.notEqual(after.b.build.url, before.b.build.url);
  const newBytes = await artifact(base, after.b.build);
  assert.notEqual(newBytes, old);
  assert.match(newBytes, /b:second:/);
  assert.equal(originalSource(newBytes, "format.ts"), second);
  assert.equal(await artifact(base, before.b.build), old);
  assert.deepEqual(await changes(base, 0), { cursor: 1, changes: [{ cursor: 1, name: after.b.name, build: after.b.build }] });
  await Bun.write(file, "export function format( {\n");
  await until(async () => (await catalog(base)).b.attempts === 3);
  assert.deepEqual(await catalog(base), { ...after, b: { ...after.b, attempts: 3 } });
  assert.equal(await artifact(base, after.b.build), newBytes);
  assert.deepEqual(await changes(base, 1), { cursor: 1, changes: [] });
  await Bun.write(file, second);
  await until(async () => (await catalog(base)).b.attempts === 4);
  assert.deepEqual(await catalog(base), { ...after, b: { ...after.b, attempts: 4 } });
  assert.deepEqual(await changes(base, 1), { cursor: 1, changes: [] });
  const third = first.replace("b:first", "b:stable");
  await Bun.write(file, third);
  await until(async () => (await catalog(base)).cursor === 2);
  const stable = await catalog(base);
  assert.deepEqual([stable.a, stable.c, stable.b.attempts], [before.a, before.c, 5]);
  assert.equal(originalSource(await artifact(base, stable.b.build), "format.ts"), third);
  assert.deepEqual(await changes(base, 1), { cursor: 2, changes: [{ cursor: 2, name: stable.b.name, build: stable.b.build }] });
  console.log(JSON.stringify({ before, after, stable, failedSaveAttempts: 3, identicalRecoveryAttempts: 4, oldBytesRetained: true }));
}

function wrongHost(base: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const req = request(`${base}/catalog`, { headers: { Host: "devhost.example" } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    req.on("error", reject);
    req.setTimeout(1200, () => req.destroy(new Error("Host test timed out")));
    req.end();
  });
}

async function httpControls(base: string): Promise<void> {
  assert.equal(await wrongHost(base), 403);
  const disallowed = await get(base, "/catalog", { headers: { Origin: "https://other.example" } });
  assert.equal(disallowed.status, 403);
  assert.equal(disallowed.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal((await get(base, "/catalog", { headers: { Origin: origin } })).headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal((await get(base, "/catalog", { method: "POST" })).status, 405);
  for (const path of ["/package.json", "/src/factory.ts", "/artifacts/%2e%2e%2fpackage.json", `/artifacts/${"f".repeat(64)}.js`, "/catalog?x=1"]) {
    assert.equal((await get(base, path)).status, 404, path);
  }
  for (const path of ["/changes", "/changes?after=-1", "/changes?after=1", "/changes?after=0&after=0"]) {
    assert.equal((await get(base, path)).status, 400, path);
  }
}

async function authorControls(root: string): Promise<string> {
  const a = join(root, "a");
  const marker = join(root, ".ran-author-code");
  const source = `await Bun.write(${JSON.stringify(marker)}, "unexpected");\n`;
  const manifest = JSON.parse(await Bun.file(join(a, "package.json")).text());
  await Bun.write(join(a, "package.json"), JSON.stringify({ ...manifest, scripts: { build: `touch "${marker}"` } }));
  await Bun.write(join(a, "vite.config.ts"), `${source}throw new Error("CONFIG EXECUTED");\n`);
  const factory = join(a, "src/factory.ts");
  await Bun.write(factory, source + (await Bun.file(factory).text()));
  return marker;
}

test("standalone CLI: metadata, immutable publication, per-plugin cursor, failed save and HTTP boundary", async () => {
  await scratch(async (root) => {
    const marker = await authorControls(root);
    const listed = await command(root, ["--list", "**/*", "a", "b"]);
    assert.equal(listed.status, 0, listed.stderr);
    const data: unknown = JSON.parse(listed.stdout);
    assert(object(data) && Array.isArray(data.plugins));
    assert.deepEqual(
      data.plugins.map((row: unknown) => {
        assert(object(row) && object(row.definition) && object(row.definition.identity));
        assert.equal(row.name, row.definition.identity.pluginId);
        return [row.name, row.version, row.build];
      }),
      ["a", "b", "c"].map((id) => [`@pylons-dev-fixture/${id}`, "0.0.0", undefined]),
    );
    assert.equal(await lstat(marker, { throwIfNoEntry: false }), undefined);
    await withHost(root, async (base, startup) => {
      assert(object(startup) && startup.catalog === `${base}/catalog` && startup.cursor === 0);
      await httpControls(base);
      await saveAndCheck(root, base);
      assert.equal(await lstat(marker, { throwIfNoEntry: false }), undefined);
    });
  });
}, 18000);
