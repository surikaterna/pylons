import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { candidateVersion } from "../../scripts/candidate-version.js";
import { checkCheckout, readPackedManifest, stageRetained, verifyTools } from "../../scripts/ci/rc-publish-io.js";
import { publishPackages, repositoryUrl } from "../../scripts/ci/rc-publish-policy.js";

async function scratch(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp("/var/tmp/pylons-publish-test-");
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function command(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(args, { cwd, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  if (!result.success) throw new Error(result.stderr.toString());
  return result.stdout.toString().trimEnd();
}

test("reads only regular unique packed package.json content without executing package scripts", () =>
  scratch(async (root) => {
    const member = "package/package.json";
    await mkdir(join(root, "package"));
    const path = join(root, "sample.tgz");
    const data = { name: "@pylons/contracts", repository: { url: repositoryUrl }, scripts: { prepublishOnly: "touch unexpected" } };
    await writeFile(join(root, member), JSON.stringify(data));
    command(root, "/usr/bin/tar", "-czf", path, "package");
    expect(readPackedManifest(path)).toEqual(data);
    expect(await Bun.file(join(root, "unexpected")).exists()).toBe(false);
    command(root, "/usr/bin/tar", "--hard-dereference", "-czf", path, member, member);
    expect(() => readPackedManifest(path)).toThrow("Duplicate");
    await rm(join(root, member));
    await symlink("../other.json", join(root, member));
    command(root, "/usr/bin/tar", "-czf", path, member);
    expect(() => readPackedManifest(path)).toThrow("Unexpected tar member");
  }));

test("binds the snapshot to the retention digest before any packed inspection", () =>
  scratch(async (root) => {
    const source = { commit: "a".repeat(40), tree: "b".repeat(40), bunLockSha256: "c".repeat(64) };
    const directory = join(root, "retained");
    const target = join(root, "snapshot");
    const names = ["contracts", "core", "source-http", "loader-mf"];
    const packages = publishPackages(names.map((name) => `@pylons/${name}@${candidateVersion}`).join(" "));
    for (const dir of [directory, target]) await mkdir(join(dir, "tarballs"), { recursive: true });
    for (const { filename } of packages) await writeFile(join(directory, "tarballs", filename), `fixture ${filename}`);
    for (const name of ["release-manifest.json", "SHA256SUMS", "SHA512SUMS"]) await writeFile(join(directory, name), "{}");
    await expect(stageRetained({ directory, manifestSha256: "d".repeat(64) }, target, packages, source)).rejects.toThrow("changed since retention");
  }));

test("accepts only canonical checksum-pinned executable Node and npm CLI without builtin config", () =>
  scratch(async (root) => {
    const node = join(root, "node");
    const bin = join(root, "npm", "bin");
    const npm = join(bin, "npm-cli.js");
    const sha256 = new Bun.CryptoHasher("sha256").update("test stub, not executable code").digest("hex");
    await mkdir(bin, { recursive: true });
    await writeFile(node, "test stub, not executable code", { mode: 0o700 });
    await writeFile(npm, "test stub, not executable code");
    const tools = { node: { path: node, sha256 }, npm: { path: npm, sha256 } };
    await verifyTools(tools);
    await expect(verifyTools({ ...tools, npm: { path: npm, sha256: "f".repeat(64) } })).rejects.toThrow("SHA-256 mismatch");
    await expect(verifyTools({ ...tools, npm: { path: "npm-cli.js", sha256 } })).rejects.toThrow("canonical absolute");
    await writeFile(join(root, "npm", "npmrc"), "tag=latest");
    await expect(verifyTools(tools)).rejects.toThrow("builtin npmrc");
  }));

test("requires exact clean HEAD, workspace and canonical origin", () =>
  scratch(async (root) => {
    const git = (...args: string[]) => command(root, "/usr/bin/git", ...args);
    git("init", "--quiet");
    git("remote", "add", "origin", "https://github.com/surikaterna/pylons");
    await writeFile(join(root, "bun.lock"), "{}\n");
    git("add", "bun.lock");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture");
    const commit = git("rev-parse", "HEAD");
    const env = { GITHUB_WORKSPACE: root };
    expect((await checkCheckout(root, commit, env)).commit).toBe(commit);
    await expect(checkCheckout(root, "a".repeat(40), env)).rejects.toThrow("HEAD must match");
    await expect(checkCheckout(root, commit, {})).rejects.toThrow("job checkout path");
    await writeFile(join(root, "untracked"), "");
    await expect(checkCheckout(root, commit, env)).rejects.toThrow("clean checkout");
    await rm(join(root, "untracked"));
    git("update-index", "--assume-unchanged", "bun.lock");
    await expect(checkCheckout(root, commit, env)).rejects.toThrow("assume-unchanged");
    git("update-index", "--no-assume-unchanged", "bun.lock");
    git("remote", "set-url", "origin", "https://github.com/some-fork/pylons");
    await expect(checkCheckout(root, commit, env)).rejects.toThrow("canonical checkout origin");
  }));
