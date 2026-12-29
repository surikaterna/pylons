import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { argv, cwd } from "node:process";

const modules = "node_modules";
assert(/^\/var\/tmp\/customer-refresh\.\w+$/.test(cwd()), "use check.sh tools");
const lock: unknown = Bun.JSONC.parse(readFileSync("bun.lock", "utf8"));
assert(lock && typeof lock === "object" && "packages" in lock);
const packages = lock.packages;

function manifest(dir: string, name: string, version: string, license: string) {
  const pkg: unknown = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  assert(pkg && typeof pkg === "object" && "name" in pkg && "version" in pkg && "license" in pkg);
  assert.deepEqual([pkg.name, pkg.version, pkg.license], [name, version, license]);
}

function cached(cache: string, line: string, parent = modules) {
  const [name, version, key, license, digest] = line.split("|");
  assert(name && version && key && license && digest && /^(@[\w-]+\/)?[\w-]+$/.test(name) && /^[\w.-]+$/.test(key));
  const source = join(cache, `${name}@${key}@@@1`);
  assert(lstatSync(source).isDirectory(), source);
  const dir = join(parent, name);
  cpSync(source, dir, { recursive: true, force: false, errorOnExist: true });
  const command = "find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum";
  assert.equal(execFileSync("find", [".", "!", "-type", "d", "!", "-type", "f"], { cwd: dir }).length, 0, name);
  const actual = execFileSync("bash", ["-euo", "pipefail", "-c", command], { cwd: dir, encoding: "utf8" });
  assert.equal(actual.split(" ")[0], digest, `${name}@${version} cache digest`);
  manifest(dir, name, version, license);
}

function archive(root: string, name: string, version: string, license = "MIT") {
  const nested = name === "@types/estree";
  const key = nested ? `rollup/${name}` : name;
  assert(packages && typeof packages === "object" && Object.hasOwn(packages, key));
  const row: unknown = Reflect.get(packages, key);
  assert(Array.isArray(row) && row[0] === `${name}@${version}`, key);
  const file = join(root, `${basename(name)}-${version}.tgz`);
  assert(lstatSync(file).isFile(), file);
  const input = readFileSync(file);
  assert.equal(`sha512-${createHash("sha512").update(input).digest("base64")}`, row[3], file);

  // Inspect and extract the same verified bytes, never reopen a mutable archive.
  const list = execFileSync("tar", ["-tzvf", "-"], { input, encoding: "utf8" });
  const prefix = nested ? "estree/" : "package/";
  for (const entry of list.trimEnd().split("\n")) {
    const path = entry.split(/\s+/).at(-1);
    assert(/^[d-]/.test(entry) && path?.startsWith(prefix) && !path.split("/").includes(".."), entry);
  }
  const dir = join(nested ? "node_modules/rollup/node_modules" : modules, name);
  mkdirSync(dirname(dir), { recursive: true });
  mkdirSync(dir);
  execFileSync("tar", ["-xzf", "-", "--no-same-owner", "--no-same-permissions", "--strip-components=1", "-C", dir], { input });
  manifest(dir, name, version, license);
  assert(readFileSync(join(dir, name.includes("rollup") ? "LICENSE.md" : "LICENSE")).length > 0);
}

const [, , cache, root] = argv;
assert(cache && root);
const pins = readFileSync(join(import.meta.dir, "cache.pins"), "utf8")
  .trimEnd()
  .split("\n");
for (const line of pins) {
  // Babel's ^6 must not shadow the repository's semver 7.8.5.
  if (line.startsWith("semver|6.3.1|")) {
    for (const owner of ["core", "helper-compilation-targets"]) cached(cache, line, join(modules, "@babel", owner, modules));
  } else cached(cache, line);
}
archive(root, "rollup", "4.69.3");
archive(root, "@rollup/rollup-linux-x64-gnu", "4.69.3");
archive(root, "@types/estree", "1.0.11");
archive(root, "postcss", "8.5.34");
archive(root, "nanoid", "3.3.20");
archive(root, "source-map-js", "1.3.0", "BSD-3-Clause");
console.log(`Verified ${pins.length} cache pins, M3 UI pins and six locked archives`);
