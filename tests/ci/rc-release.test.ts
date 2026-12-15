import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { candidateVersion } from "../../scripts/candidate-version.js";
import { checkApprovedVersions } from "../../scripts/ci/rc-release-approval.js";
import { record } from "../../scripts/policy.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const readSource = (directory: string): Promise<unknown> => Bun.file(join(root, "packages", directory, "package.json")).json();
const approval = ["contracts", "core", "source-http", "loader-mf"].map((name) => `@pylons/${name}@${candidateVersion}`).join(" ");
const rc0 = "0.1.0-rc.0";

test("only PR rehearsal derives pairs; dispatch requires independent matching approval", () => {
  const preflight = (...args: string[]) => Bun.spawnSync([process.execPath, "scripts/ci/rc-release-approval.ts", ...args], { cwd: root });
  for (const args of [
    ["pull_request", ""],
    ["workflow_dispatch", approval],
  ]) {
    const result = preflight(...args);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString().trim()).toBe(candidateVersion);
  }
  for (const args of [
    ["push", approval],
    ["workflow_dispatch"],
    ["workflow_dispatch", ""],
    ["workflow_dispatch", approval.replaceAll(candidateVersion, rc0)],
  ]) {
    expect(preflight(...args).exitCode).not.toBe(0);
  }
});

test("accepts independent approval in any order only when the exact sources match", async () => {
  await expect(checkApprovedVersions(approval.split(" ").reverse().join("\n"), readSource)).resolves.toBe(candidateVersion);
  await expect(
    checkApprovedVersions(approval, async (directory) =>
      directory === "contracts" ? { ...record(await readSource(directory)), version: "0.1.0-rc.0" } : readSource(directory),
    ),
  ).rejects.toThrow("Contracts manifest");
  await expect(
    checkApprovedVersions(approval, async (directory) =>
      directory === "core" ? { ...record(await readSource(directory)), dependencies: { "@pylons/contracts": `^${candidateVersion}` } } : readSource(directory),
    ),
  ).rejects.toThrow("exact dependency");
});

test("rejects repository metadata drift for any source package", async () => {
  for (const name of ["contracts", "core", "source-http", "loader-mf"]) {
    const manifest = record(await readSource(name));
    const repository = record(manifest.repository);
    for (const change of [{ type: "svn" }, { url: "https://github.com/surikaterna/pylons" }, { directory: "packages/dev" }]) {
      const read = (directory: string) =>
        directory === name ? Promise.resolve({ ...manifest, repository: { ...repository, ...change } }) : readSource(directory);
      await expect(checkApprovedVersions(approval, read)).rejects.toThrow("manifest must match");
    }
  }
});

test("rejects missing approval, RC0, a mixed version set, and duplicate pairs", async () => {
  for (const invalid of ["", approval.replaceAll(candidateVersion, rc0), approval.replace(candidateVersion, rc0), approval.replace("/loader-mf@", "/core@")]) {
    await expect(checkApprovedVersions(invalid, readSource)).rejects.toThrow("exactly four distinct");
  }
});

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

function checkSource(cwd: string, ...args: string[]): { status: number; error: string } {
  const helper = join(root, "scripts/ci/rc-release-source.sh");
  const result = Bun.spawnSync(["sh", "-ec", '. "$1"; shift; "$@"', "sh", helper, ...args], { cwd });
  return { status: result.exitCode, error: result.stderr.toString() };
}

function expectRejection(cwd: string, args: string[], message: string): void {
  const result = checkSource(cwd, ...args);
  expect(result.status).toBe(1);
  expect(result.error).toContain(message);
}

test("binds dispatch qualification and PR rehearsal to the exact clean checked-out event SHA", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pylons-rc-source-"));
  try {
    git(cwd, "init", "--quiet");
    git(cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "fixture");
    const sha = git(cwd, "rev-parse", "HEAD");
    const wrong = "1".repeat(40);
    const source = "check_event_source";
    const dispatch = [source, "workflow_dispatch", "refs/heads/develop"];
    expect(checkSource(cwd, ...dispatch, sha).status).toBe(0);
    expect(checkSource(cwd, source, "pull_request", "develop", sha).status).toBe(0);
    expectRejection(cwd, [...dispatch, ""], "full 40-character");
    expectRejection(cwd, [...dispatch, sha.slice(0, 7)], "full 40-character");
    expectRejection(cwd, [...dispatch, "g".repeat(40)], "lowercase hexadecimal");
    expectRejection(cwd, [...dispatch, wrong], "checkout HEAD does not equal");
    expectRejection(cwd, [source, "pull_request", "develop", wrong], "checkout HEAD does not equal");
    expectRejection(cwd, [source, "workflow_dispatch", "refs/tags/develop", sha], "dispatch on develop");
    writeFileSync(join(cwd, "dirty"), "");
    expectRejection(cwd, [...dispatch, sha], "checkout is dirty");
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
});

test("the upload gate requires a develop dispatch and its clean exact checkout", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pylons-rc-upload-"));
  try {
    git(cwd, "init", "--quiet");
    git(cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "fixture");
    const sha = git(cwd, "rev-parse", "HEAD");
    const upload = "require_upload_source";
    const dispatch = [upload, "workflow_dispatch", "refs/heads/develop"];
    expect(checkSource(cwd, ...dispatch, sha).status).toBe(0);
    expectRejection(cwd, [upload, "pull_request", "develop", sha], "upload requires a manual develop dispatch");
    expectRejection(cwd, [upload, "workflow_dispatch", "refs/tags/develop", sha], "upload requires a manual develop dispatch");
    expectRejection(cwd, [...dispatch, "1".repeat(40)], "checkout HEAD does not equal");
    writeFileSync(join(cwd, "dirty"), "");
    expectRejection(cwd, [...dispatch, sha], "checkout is dirty");
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
});

test("rejects RC0 publish and reruns before retaining or requesting OIDC; still allows RC0 qualification", () => {
  const gate = "check_publish_request";
  const approved = ["workflow_dispatch", "surikaterna/pylons", "1", candidateVersion];
  expect(checkSource(root, gate, "false", "pull_request", "", "", candidateVersion).status).toBe(0);
  expect(checkSource(root, gate, "false", "pull_request", "", "", "0.1.0-rc.0").status).toBe(0);
  expect(checkSource(root, gate, "false", ...approved.slice(0, 3), "0.1.0-rc.0").status).toBe(0);
  expect(checkSource(root, gate, "true", ...approved).status).toBe(0);
  expectRejection(root, [gate, "true", ...approved.slice(0, 3), "0.1.0-rc.0"], "immutable RC0");
  expectRejection(root, [gate, "true", "workflow_dispatch", "surikaterna/pylons", "2", candidateVersion], "fresh manual dispatch");
  expectRejection(root, [gate, "true", "workflow_dispatch", "fork/pylons", "1", candidateVersion], "canonical repository");
  expectRejection(root, [gate, "true", "pull_request", ...approved.slice(1)], "fresh manual dispatch");
  expectRejection(root, [gate, "yes", ...approved], "must be true or false");
});
