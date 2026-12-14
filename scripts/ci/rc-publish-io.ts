import assert from "node:assert/strict";
import { constants } from "node:fs";
import { access, lstat, open, readdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { type Approval, baselineCommit, type Environment, type PublishPackage, repository, sha256 } from "./rc-publish-policy.js";
import { checkApprovedVersions } from "./rc-release-approval.js";
import { verifyReleaseArtifacts } from "./rc-release-artifacts.js";

type Tool = { path: string; sha256: string };
export type PublishTools = { node: Tool; npm: Tool };
export type RetainedInput = { directory: string; manifestSha256: string };
const systemEnv = { PATH: "/usr/bin:/bin", LC_ALL: "C" };

function command(args: string[], cwd: string, label: string): string {
  const result = Bun.spawnSync(args, { cwd, env: systemEnv, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 30_000 });
  assert(result.success, label);
  return result.stdout.toString();
}

export async function checkCheckout(root: string, commit: string, env: Environment) {
  const git = (...args: string[]) => command(["/usr/bin/git", ...args], root, "Could not inspect release checkout");
  assert(root === env.GITHUB_WORKSPACE && root === (await realpath(root)), "Expected the canonical job checkout path");
  assert.equal(git("rev-parse", "--show-toplevel").trimEnd(), root, "Expected the checkout root");
  assert.equal(git("rev-parse", "--verify", "HEAD").trim(), commit, "Checkout HEAD must match approved SHA");
  const origin = git("config", "--local", "--get-all", "remote.origin.url").trimEnd();
  assert(origin === `https://github.com/${repository}` || origin === `https://github.com/${repository}.git`, "Expected the canonical checkout origin");
  assert(!/^[a-zS] /m.test(git("ls-files", "-v")), "Checkout cannot hide assume-unchanged or skip-worktree files");
  assert(git("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none") === "", "Expected a clean checkout");
  const tree = git("rev-parse", "--verify", `${commit}^{tree}`).trim();
  const bunLockSha256 = new Bun.CryptoHasher("sha256").update(git("show", `${commit}:bun.lock`)).digest("hex");
  return { commit, tree, bunLockSha256 };
}

export async function checkSourceApproval(root: string, approval: Approval, version: string): Promise<void> {
  const actual = await checkApprovedVersions(approval.approvedVersions, (directory) => Bun.file(join(root, "packages", directory, "package.json")).json());
  assert.equal(actual, version, "Source qualification and publication versions differ");
}

async function copyEvidence(source: string, destination: string): Promise<void> {
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    assert(stat.isFile() && stat.nlink === 1, "Expected a regular single-link retained file");
    await writeFile(destination, await file.readFile(), { flag: "wx", mode: 0o400 });
  } finally {
    await file.close();
  }
}

async function copyInventory(source: string, destination: string, names: string[], directories: string[] = []): Promise<void> {
  assert(source === (await realpath(source)), "Expected a canonical retained directory");
  assert.deepEqual((await readdir(source)).sort(), [...names, ...directories].sort(), "Unexpected retained inventory");
  for (const name of names) await copyEvidence(join(source, name), join(destination, name));
}

export async function stageRetained(
  input: RetainedInput,
  destination: string,
  packages: PublishPackage[],
  source: Awaited<ReturnType<typeof checkCheckout>>,
): Promise<void> {
  assert(isAbsolute(input.directory) && sha256.test(input.manifestSha256), "Expected absolute retained directory and independent manifest SHA-256");
  await copyInventory(input.directory, destination, ["SHA256SUMS", "SHA512SUMS", "release-manifest.json"], ["tarballs"]);
  await copyInventory(
    join(input.directory, "tarballs"),
    join(destination, "tarballs"),
    packages.map(({ filename }) => filename),
  );
  // Verify the exact private snapshot later given to npm, not the mutable download directory.
  await verifyReleaseArtifacts(destination, { manifestSha256: input.manifestSha256, source, baselineCommit });
}

export function readPackedManifest(path: string): unknown {
  const cwd = "/var/tmp";
  const member = "package/package.json";
  const base = ["/usr/bin/tar", "--gzip", "--ignore-zeros", "--absolute-names", "--file", path];
  const list = command([...base, "--list", "--verbose", "--numeric-owner", "--quoting-style=escape"], cwd, "Could not inspect retained tarball");
  const paths = new Set<string>();
  for (const row of list.trimEnd().split("\n")) {
    // Both npm and this reader must see one unambiguous regular manifest. Reject links and path aliases.
    const parsed = /^([-d])\S{9}\s+\d+\/\d+\s+\d+\s+\S+ \S+ (package(?:\/[a-zA-Z0-9._-]+)*\/?)$/.exec(row);
    const [, type, name] = parsed ?? [];
    assert(name && !name.split("/").some((part) => part === "." || part === ".."), "Unexpected tar member path or type");
    const normalized = name.replace(/\/$/, "");
    assert(!paths.has(normalized) && (normalized !== member || (type === "-" && name === member)), "Duplicate or non-regular packed manifest/member");
    paths.add(normalized);
  }
  assert(paths.has(member), "Missing packed package.json");
  return JSON.parse(command([...base, "--extract", "--to-stdout", "--", member], cwd, "Could not read packed package.json"));
}

export async function verifyTools(tools: PublishTools): Promise<void> {
  assert(basename(tools.node.path) === "node" && basename(tools.npm.path) === "npm-cli.js", "Expected Node and npm CLI entry paths");
  for (const { path, sha256: digest } of [tools.node, tools.npm]) {
    assert(isAbsolute(path) && path === (await realpath(path)) && sha256.test(digest), "Expected canonical absolute tool paths with SHA-256 pins");
    assert((await lstat(path)).isFile(), "Expected a regular tool file");
    const actual = new Bun.CryptoHasher("sha256").update(await Bun.file(path).arrayBuffer()).digest("hex");
    assert(actual === digest, "Publish tool SHA-256 mismatch");
  }
  await access(tools.node.path, constants.X_OK);
  const builtin = join(dirname(dirname(tools.npm.path)), "npmrc");
  assert(!(await lstat(builtin, { throwIfNoEntry: false })), "Publish npm installation cannot supply a builtin npmrc");
}
