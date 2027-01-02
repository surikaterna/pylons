import { test } from "bun:test";
import { strict as assert } from "node:assert";
import { cp, lstat, mkdtemp, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { parsePluginDefinition } from "@pylons/contracts";
import { object } from "../src/plugins.js";
import { command, until, withHost } from "./harness.js";
import { assertFactory, assertMapped } from "./quickstart-artifacts.js";

const example = join(import.meta.dir, "../../../examples/host-plugin-quickstart");
const entry = join(import.meta.dir, "../quickstart/cli.ts");
const inputs = ["author/*"];
const handler = "author/title-case/convertTitle.ts";
const mappedPath = `pylons-source:///@pylons-demo/title-case/${handler}`;
const markers = { before: "initial.toUpperCase()", edited: "initial.toLowerCase()" };

async function scratch(work: (path: string) => Promise<void>) {
  const root = await mkdtemp("/tmp/opencode/pylons-quickstart-dev.");
  try {
    await cp(join(example, "author"), join(root, "author"), { recursive: true });
    await cp(join(example, "title-contract.ts"), join(root, "title-contract.ts"));
    await work(root);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

async function get(base: string, route: string) {
  const response = await fetch(`${base}${route}`, { signal: AbortSignal.timeout(1500) });
  assert.equal(response.status, 200);
  return response;
}

function definition(row: unknown) {
  assert(object(row));
  const parsed = parsePluginDefinition(row.definition);
  assert(parsed.success);
  assert.equal(row.name, parsed.data.identity.pluginId);
  assert.equal(row.version, parsed.data.identity.definitionVersion);
  return parsed.data;
}

function executable(row: unknown) {
  assert(object(row) && typeof row.attempts === "number" && object(row.build));
  const { id, url, bytes } = row.build;
  assert(typeof id === "string" && typeof url === "string" && typeof bytes === "number");
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(url, `/artifacts/${id}.js`);
  return { definition: definition(row), attempts: row.attempts, build: { id, url, bytes } };
}

async function catalog(base: string) {
  const data: unknown = await (await get(base, "/catalog")).json();
  assert(object(data) && Array.isArray(data.plugins) && data.plugins.length === 3 && typeof data.cursor === "number");
  const [slug, titleCase, owner]: unknown[] = data.plugins;
  assert(object(owner) && owner.build === undefined && owner.attempts === 0);
  return { cursor: data.cursor, slug: executable(slug), titleCase: executable(titleCase), owner: definition(owner) };
}

async function artifact(base: string, build: ReturnType<typeof executable>["build"]) {
  const response = await get(base, build.url);
  const bytes = await response.arrayBuffer();
  assert.equal(bytes.byteLength, build.bytes);
  assert.equal(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"), build.id);
  return new TextDecoder().decode(bytes);
}

async function listWithoutEvaluating(root: string) {
  const file = join(root, handler);
  const original = await Bun.file(file).text();
  const marker = join(root, "ran-author-code");
  await Bun.write(file, `await Bun.write(${JSON.stringify(marker)}, "unexpected");\nthrow new Error("DO NOT RUN");\n${original}`);
  const listed = await command(root, ["--list", ...inputs], entry);
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(await lstat(marker, { throwIfNoEntry: false }), undefined);
  const data: unknown = JSON.parse(listed.stdout);
  assert(object(data) && Array.isArray(data.plugins) && data.plugins.length === 3);
  assert(data.plugins.every((row: unknown) => object(row) && row.build === undefined));
  await Bun.write(file, original);
  return data.plugins.map(definition);
}

async function checkFailure(root: string, base: string, after: Awaited<ReturnType<typeof catalog>>, good: string, valid: string) {
  const file = join(root, handler);
  await Bun.write(file, "export const factory = (\n");
  await until(async () => (await catalog(base)).titleCase.attempts === 3);
  assert.deepEqual(await catalog(base), { ...after, titleCase: { ...after.titleCase, attempts: 3 } });
  assert.equal(await artifact(base, after.titleCase.build), good);
  assert.deepEqual(await (await get(base, "/changes?after=1")).json(), { cursor: 1, changes: [] });
  await Bun.write(file, valid);
  await until(async () => (await catalog(base)).titleCase.attempts === 4);
  assert.deepEqual(await catalog(base), { ...after, titleCase: { ...after.titleCase, attempts: 4 } });
  assert.deepEqual(await (await get(base, "/changes?after=1")).json(), { cursor: 1, changes: [] });
}

async function editAndCheck(root: string, base: string, before: Awaited<ReturnType<typeof catalog>>) {
  const path = join(root, handler);
  const original = await Bun.file(path).text();
  const edited = original.replace(markers.before, markers.edited);
  assert.notEqual(edited, original);
  const old = await artifact(base, before.titleCase.build);
  assertMapped(old, mappedPath, original, markers.before);
  await Bun.write(path, edited);
  await until(async () => (await catalog(base)).cursor === 1);
  const after = await catalog(base);
  assert.deepEqual(after.slug, before.slug);
  assert.deepEqual(after.owner, before.owner);
  assert.equal(after.titleCase.attempts, 2);
  assert.notEqual(before.titleCase.build.id, after.titleCase.build.id);
  const good = await artifact(base, after.titleCase.build);
  const sourceMap = assertMapped(good, mappedPath, edited, markers.edited);
  await assertFactory(good, after.titleCase.definition, { capabilityId: "title-case.convert", contractVersion: "2" }, "hello world");
  assert.equal(await artifact(base, before.titleCase.build), old);
  assert.deepEqual(await (await get(base, "/changes?after=0")).json(), {
    cursor: 1,
    changes: [{ cursor: 1, name: "@pylons-demo/title-case", build: after.titleCase.build }],
  });
  await checkFailure(root, base, after, good, edited);
  console.log(JSON.stringify({ slug: before.slug.build.id, titleCaseBefore: before.titleCase.build.id, titleCaseAfter: after.titleCase.build.id, sourceMap }));
}

test("quickstart CLI selects canonical declarations and builds, maps and rebuilds the real author factories", async () => {
  await scratch(async (root) => {
    const listed = await listWithoutEvaluating(root);
    await Bun.write(join(root, "author/title-tools/handler.ts"), "not even valid TypeScript {");
    const diagnostics = await withHost(
      root,
      async (base) => {
        const before = await catalog(base);
        assert.deepEqual(listed, [before.slug.definition, before.titleCase.definition, before.owner]);
        assert.deepEqual(
          listed.map((item) => item.identity.pluginId),
          ["@pylons-demo/slugify-title", "@pylons-demo/title-case", "@pylons-demo/title-tools"],
        );
        assert.equal(before.owner.contributions[0]?.kind, "example:title-point");
        assert.equal(before.owner.extensions.length, 0);
        assert.deepEqual([before.cursor, before.slug.attempts, before.titleCase.attempts], [0, 1, 1]);
        assert.notEqual(before.slug.build.id, before.titleCase.build.id);
        await assertFactory(
          await artifact(base, before.slug.build),
          before.slug.definition,
          { capabilityId: "slugify-title.generate", contractVersion: "2" },
          "hello-world",
        );
        await assertFactory(
          await artifact(base, before.titleCase.build),
          before.titleCase.definition,
          { capabilityId: "title-case.convert", contractVersion: "2" },
          "Hello World",
        );
        await editAndCheck(root, base, before);
      },
      { entry, inputs },
    );
    assert.match(diagnostics, /\[@pylons-demo\/title-case\][\s\S]*convertTitle\.ts[\s\S]*ERROR/);
    assert.doesNotMatch(diagnostics, /\[@pylons-demo\/(?:slugify-title|title-tools)\]/);
  });
}, 15000);

test("quickstart allowlist excludes arbitrary siblings, other JSON and symlinked common source", async () => {
  await scratch(async (root) => {
    const path = join(root, "author/title-case/handler.ts");
    await Bun.write(join(root, "other.ts"), "export const other = {};");
    const invalid: [string, RegExp][] = [
      ['export { other as factory } from "../../other.js";', /Import escapes plugin directory/],
      ['export { default as factory } from "../title-tools/package.json" with { type: "json" };', /only literal source imports and static own-package JSON/],
      ['export const factory = import("./package.json");', /only literal source imports and static own-package JSON/],
    ];
    for (const [source, error] of invalid) {
      await Bun.write(path, source);
      const result = await command(root, ["author/title-case"], entry);
      assert.equal(result.status, 1);
      assert.match(result.stderr, error);
    }
    const shared = join(root, "title-contract.ts");
    await rm(shared);
    await symlink(join(example, "title-contract.ts"), shared);
    const result = await command(root, ["author/slugify-title"], entry);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Shared source must have a real path/);
  });
});
