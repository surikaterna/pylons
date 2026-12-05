import { test } from "bun:test";
import { strict as assert } from "node:assert";
import { cp, mkdir, rename, symlink } from "node:fs/promises";
import { join } from "node:path";
import { command, scratch } from "./harness.js";

async function rejects(root: string, args: string[], reason: RegExp): Promise<void> {
  const result = await command(root, args);
  assert.equal(result.status, 1, JSON.stringify({ args, ...result }));
  assert.equal(result.stdout, "");
  assert.match(result.stderr, reason);
}

test("selection prunes generated directories, rejects invalid patterns, duplicates and symlink escapes", async () => {
  await scratch(async (root) => {
    for (const dir of ["node_modules", "dist", "worktrees", ".scratch"]) {
      await cp(join(root, "a"), join(root, dir, "shadow"), { recursive: true });
    }
    const listed = await command(root, ["--list", "**/*", "b"]);
    assert.equal(listed.status, 0, listed.stderr);
    assert.equal(JSON.parse(listed.stdout).plugins.length, 3);
    for (const invalid of ["../a", "/a", "./a", "a/../b", "node_modules/shadow", "a/**b", "{a,b}", `${"a/".repeat(12)}a`]) {
      await rejects(root, ["--list", invalid], /Invalid root-relative path or glob/);
    }
    await rejects(root, ["--list", "a", "no-*"], /No plugin directory matches/);
    await cp(join(root, "a"), join(root, "duplicate"), { recursive: true });
    await rejects(root, ["--list", "a", "duplicate"], /Conflicting npm plugin ID/);
    await cp(join(root, "b"), join(root, "a", "nested"), { recursive: true });
    await rejects(root, ["--list", "a", "a/nested"], /Nested selected packages/);
    await symlink("/tmp/opencode", join(root, "external"));
    await rejects(root, ["--list", "external"], /Symlink in selection/);
    await rejects(root, ["--list", "ext*"], /Symlink in selection/);
    await rejects(join(root, "external"), ["--list", "a"], /no symlink components/);
  });
});

test("invalid package declarations, symlink manifests and bounded enumeration fail closed", async () => {
  await scratch(async (root) => {
    const manifest = join(root, "a/package.json");
    const raw = await Bun.file(manifest).text();
    for (const [invalid, expected] of [
      [raw.replace("0.0.0", "latest"), /Invalid portable package.json#pylons/],
      [raw.replace('"schemaVersion":1', '"entry":"src/factory.ts"'), /Invalid portable package.json#pylons/],
      [raw.replace('"schemaVersion"', '"name":"duplicated","schemaVersion"'), /Invalid portable package.json#pylons/],
      [raw.replace('"private":true', '"private":false'), /Expected private ESM package/],
    ] satisfies [string, RegExp][]) {
      await Bun.write(manifest, invalid);
      await rejects(root, ["--list", "a"], expected);
    }
    await Bun.write(manifest, `${raw}${" ".repeat(16384)}`);
    await rejects(root, ["--list", "a"], /file exceeds byte limit/);
    await rename(manifest, join(root, "elsewhere.json"));
    await symlink(join(root, "elsewhere.json"), manifest);
    await rejects(root, ["--list", "a"], /Not a regular file/);
    await mkdir(join(root, ...Array.from({ length: 13 }, () => "deep")), { recursive: true });
    await rejects(root, ["--list", "deep/**"], /Selection depth exceeds limit/);
  });
});

test("glob discovery caps directory entries before sorting", async () => {
  await scratch(async (root) => {
    const directory = join(root, "over-budget");
    await mkdir(directory);
    for (let batch = 0; batch < 65; batch++) {
      await Promise.all(Array.from({ length: 64 }, (_, offset) => Bun.write(join(directory, `${batch}-${offset}.txt`), "")));
    }
    await rejects(root, ["--list", "over-budget/*"], /Directory entries exceed enumeration limit/);
  });
});

test("build refuses a source symlink, an outside-root import, a bare import and a residual dynamic edge", async () => {
  await scratch(async (root) => {
    const file = join(root, "b/src/factory.ts");
    await Bun.write(join(root, "other.ts"), "export const sibling = 'no';");
    await Bun.write(file, 'export { sibling as factory } from "../../other.js";');
    await rejects(root, ["b"], /Import escapes plugin directory/);
    await Bun.write(file, 'export { readFile as factory } from "node:fs";');
    await rejects(root, ["b"], /Not a local source import/);
    await Bun.write(file, "export function factory(path: string) { return import(path); }");
    await rejects(root, ["b"], /self-contained ESM factory/);
    await Bun.write(file, "export const missingFactory = 1;");
    await rejects(root, ["b"], /self-contained ESM factory/);
    await symlink(join(root, "other.ts"), join(root, "b/src/linked.ts"));
    await rejects(root, ["b"], /Symlink in plugin source tree/);
  });
});
