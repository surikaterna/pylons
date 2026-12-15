import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { candidateVersion } from "../scripts/candidate-version.js";
import { record } from "../scripts/policy.js";
import { checkedManifest, checkLock, consumed } from "../scripts/version-packages.js";

const next = `0.1.0-rc.${BigInt(candidateVersion.split("rc.")[1] ?? "") + 1n}`;

test("only the existing RC1 prerelease lineage with retained, unique entries can advance", () => {
  const state = { ...record(JSON.parse(readFileSync(".changeset/pre.json", "utf8"))), changesets: ["core"] };
  expect(consumed(state, ["core", "contracts"])).toEqual(["core"]);
  for (const change of [{ mode: "exit" }, { tag: "latest" }, { initialVersions: {} }, { changesets: ["missing"] }, { changesets: ["core", "core"] }]) {
    expect(() => consumed({ ...state, ...change }, ["core"])).toThrow();
  }
});

test("reject stable, skipped, mixed, ranged and vendor changes even with valid generated JSON", () => {
  const original = readFileSync("packages/loader-mf/package.json", "utf8");
  const expected = original.replaceAll(candidateVersion, next);
  expect(checkedManifest(original, JSON.stringify(JSON.parse(expected)))).toBe(expected);
  for (const version of ["0.1.0", `${next}0`, candidateVersion, `^${next}`]) {
    expect(() => checkedManifest(original, expected.replace(next, version))).toThrow();
    expect(() => checkedManifest(original, expected.replace(`"@pylons/contracts": "${next}"`, `"@pylons/contracts": "${version}"`))).toThrow();
  }
  expect(() => checkedManifest(original, expected.replace("2.9.0", "2.9.1"))).toThrow();
});

test("lock regeneration must refresh all seven pins without disturbing private or registry records", () => {
  const original = readFileSync("bun.lock", "utf8");
  const expected = original.replaceAll(candidateVersion, next);
  checkLock(original, expected);
  for (const changed of [expected.replace(next, candidateVersion), expected.replace("5.4.21", "5.4.22"), expected.replace("sha512-", "sha256-")]) {
    expect(() => checkLock(original, changed)).toThrow();
  }
});
