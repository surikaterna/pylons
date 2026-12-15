import { afterAll, beforeAll, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { candidateVersion as version } from "../../scripts/candidate-version.js";
import { retrieveReleaseArtifact } from "../../scripts/ci/rc-release-download.js";
import { capture } from "../../scripts/pack-check.js";
import { readRetentionSource } from "../../scripts/size-retention.js";

const repo = "surikaterna/pylons";
const api = `https://api.github.com/repos/${repo}/actions`;
const signedUrl = "https://download.example.invalid/archive.zip?signature=fixture";
const token = "fixture-token-not-a-credential";
const baseline = "67c049155399370af1012ecbb38b2c57e80ccc30";
const sum = (bytes: string | Buffer, algorithm: "sha256" | "sha512" = "sha256") => new Bun.CryptoHasher(algorithm).update(bytes);

let scratch: string;
let checkout: string;
let sourceSha: string;
let manifestSha256: string;
let cleanZip: Buffer;
let linkedZip: Buffer;
let tamperedZip: Buffer;

async function prepareCheckout(): Promise<void> {
  checkout = join(scratch, "checkout");
  await mkdir(checkout);
  const git = (...args: string[]) => capture(["git", ...args], checkout).trim();
  git("init", "--quiet");
  await writeFile(join(checkout, "bun.lock"), "fixture lock\n");
  git("add", "bun.lock");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  sourceSha = git("rev-parse", "HEAD");
}

async function makeRelease(directory: string) {
  await mkdir(join(directory, "tarballs"), { recursive: true });
  const entries = ["contracts", "core", "source-http", "loader-mf"].map((name) => {
    const bytes = `fixture for ${name}`;
    const filename = `pylons-${name}-${version}.tgz`;
    const sha512 = sum(bytes, "sha512");
    const pkg = {
      name: `@pylons/${name}`,
      version,
      filename,
      bytes: Buffer.byteLength(bytes),
      sha256: sum(bytes).digest("hex"),
      integrity: `sha512-${sha512.copy().digest("base64")}`,
    };
    return { bytes, pkg, sha512: sha512.digest("hex") };
  });
  for (const { bytes, pkg } of entries) await writeFile(join(directory, "tarballs", pkg.filename), bytes);
  await writeFile(join(directory, "SHA256SUMS"), entries.map(({ pkg }) => `${pkg.sha256}  ${pkg.filename}\n`).join(""));
  await writeFile(join(directory, "SHA512SUMS"), entries.map(({ pkg, sha512 }) => `${sha512}  ${pkg.filename}\n`).join(""));
  const manifest = JSON.stringify({
    schemaVersion: 1,
    source: readRetentionSource(checkout, sourceSha),
    baseline: { commit: baseline, profile: "lean-baseline" },
    packages: entries.map(({ pkg }) => pkg),
    receipts: { baseline: ["b".repeat(64), "b".repeat(64)], candidate: ["c".repeat(64), "c".repeat(64)] },
    tools: { bun: "1.4.2", compiler: "5.9.3", gzip: "gzip 1.15", brotli: "brotli 1.2.0" },
  });
  manifestSha256 = sum(manifest).digest("hex");
  await writeFile(join(directory, "release-manifest.json"), manifest);
  return ["SHA256SUMS", "SHA512SUMS", "release-manifest.json", ...entries.map(({ pkg }) => `tarballs/${pkg.filename}`)];
}

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "pylons-download-fixture-"));
  await prepareCheckout();
  const directory = join(scratch, "release");
  const names = await makeRelease(directory);
  const archive = async (label: string) => {
    const path = join(scratch, `${label}.zip`);
    capture(["zip", "-q", "-D", "-y", path, ...names], directory);
    return readFile(path);
  };
  cleanZip = await archive("clean");
  await writeFile(join(directory, `tarballs/pylons-core-${version}.tgz`), "fixture for CORE");
  tamperedZip = await archive("tampered");
  await rm(join(directory, "SHA512SUMS"));
  await symlink("SHA256SUMS", join(directory, "SHA512SUMS"));
  linkedZip = await archive("linked");
});

afterAll(async () => {
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

function input(zip: Buffer) {
  return { repo, run: "123", attempt: "2", sourceSha, id: "987", zipSha256: sum(zip).digest("hex"), manifestSha256 };
}

type FixtureOverrides = {
  run?: Record<string, unknown>;
  artifact?: Record<string, unknown>;
  redirect?: string;
};

function mockGitHub(zip: Buffer, overrides: FixtureOverrides = {}) {
  const calls: string[] = [];
  const request = async (url: URL, init: RequestInit) => {
    calls.push(url.href);
    expect(init.redirect).toBe("manual");
    if (url.href === signedUrl) {
      expect(init.headers).toBeUndefined();
      return new Response(new Uint8Array(zip));
    }
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${token}`);
    switch (url.href) {
      case `${api}/runs/123/attempts/2`:
        return Response.json({
          id: 123,
          run_attempt: 2,
          head_sha: sourceSha,
          head_branch: "develop",
          event: "workflow_dispatch",
          status: "in_progress",
          conclusion: null,
          ...overrides.run,
        });
      case `${api}/artifacts/987`:
        return Response.json({
          id: 987,
          name: "checked-packages-123-2",
          expired: false,
          digest: `sha256:${sum(zip).digest("hex")}`,
          workflow_run: { id: 123, head_sha: sourceSha },
          ...overrides.artifact,
        });
      case `${api}/artifacts/987/zip`:
        return Response.redirect(overrides.redirect ?? signedUrl);
      default:
        throw new Error("Unexpected request");
    }
  };
  return { calls, request };
}

test("downloads the exact in-progress attempt by ID without forwarding the token", async () => {
  const { calls, request } = mockGitHub(cleanZip);
  const release = await retrieveReleaseArtifact(input(cleanZip), checkout, token, request);
  try {
    expect(calls).toEqual([`${api}/runs/123/attempts/2`, `${api}/artifacts/987`, `${api}/artifacts/987/zip`, signedUrl]);
    expect(await readdir(dirname(release))).toEqual(["release"]);
    expect((await lstat(dirname(release))).mode & 0o777).toBe(0o700);
    expect(await readFile(join(release, `tarballs/pylons-core-${version}.tgz`), "utf8")).toBe("fixture for core");
  } finally {
    await rm(dirname(release), { recursive: true, force: true });
  }
});

test.each([
  [{ repo: "fork/pylons" }, "canonical release repository"],
  [{ id: "987\n123" }, "positive decimal"],
  [{ id: "9007199254740993" }, "positive decimal"],
  [{ sourceSha: "a".repeat(40) }, "checkout HEAD"],
  [{ zipSha256: "x".repeat(64) }, "independent lowercase"],
  [{ manifestSha256: "" }, "independent lowercase"],
] as const)("rejects invalid input %j before requests", async (changes, message) => {
  const { request, calls } = mockGitHub(cleanZip);
  await expect(retrieveReleaseArtifact({ ...input(cleanZip), ...changes }, checkout, token, request)).rejects.toThrow(message);
  expect(calls).toEqual([]);
});

test.each([
  [{ run: { id: 234 } }, "Unexpected release run", 1],
  [{ run: { run_attempt: 1 } }, "Unexpected release run", 1],
  [{ run: { event: "pull_request" } }, "Unexpected release run", 1],
  [{ run: { head_branch: "main" } }, "Unexpected release run", 1],
  [{ run: { head_sha: "a".repeat(40) } }, "Unexpected release run", 1],
  [{ artifact: { id: 986 } }, "artifact ID or name", 2],
  [{ artifact: { name: "checked-packages-123-1" } }, "artifact ID or name", 2],
  [{ artifact: { workflow_run: { id: 234 } } }, "artifact run or source", 2],
  [{ artifact: { workflow_run: { id: 123, head_sha: "a".repeat(40) } } }, "artifact run or source", 2],
  [{ artifact: { expired: true } }, "expired", 2],
  [{ artifact: { digest: `sha256:${"a".repeat(64)}` } }, "artifact digest", 2],
] satisfies [FixtureOverrides, string, number][])("rejects mismatched GitHub metadata %j before the ZIP request", async (overrides, message, count) => {
  const { request, calls } = mockGitHub(cleanZip, overrides);
  await expect(retrieveReleaseArtifact(input(cleanZip), checkout, token, request)).rejects.toThrow(message);
  expect(calls).toHaveLength(count);
});

test("rejects a downgrade redirect and doesn't surface signed URLs or credentials from network errors", async () => {
  const { request, calls } = mockGitHub(cleanZip, { redirect: signedUrl.replace("https:", "http:") });
  await expect(retrieveReleaseArtifact(input(cleanZip), checkout, token, request)).rejects.toThrow(/^Could not download the GitHub release ZIP by ID$/);
  expect(calls).toHaveLength(3);
  await expect(
    retrieveReleaseArtifact(input(cleanZip), checkout, token, async () => {
      throw new Error(`${token} ${signedUrl}`);
    }),
  ).rejects.toThrow(/^Could not read GitHub release metadata$/);
});

test("rejects changed ZIP bytes before inspection", async () => {
  const { request } = mockGitHub(tamperedZip, { artifact: { digest: `sha256:${input(cleanZip).zipSha256}` } });
  await expect(retrieveReleaseArtifact(input(cleanZip), checkout, token, request)).rejects.toThrow("Downloaded release ZIP SHA-256 mismatch");
});

test.each([
  ["symbolic link", () => linkedZip, "only regular release ZIP members"],
  ["duplicate", () => Buffer.from(cleanZip.toString("latin1").replaceAll("SHA512SUMS", "SHA256SUMS"), "latin1"), "ZIP member inventory"],
  ["traversal", () => Buffer.from(cleanZip.toString("latin1").replaceAll("SHA512SUMS", "../escaped"), "latin1"), "ZIP member inventory"],
  ["local header traversal", () => Buffer.from(cleanZip.toString("latin1").replace("SHA512SUMS", "../escaped"), "latin1"), "Could not read release ZIP member"],
  ["modified tarball", () => tamperedZip, "archive digest"],
] as const)("rejects a digest-matching ZIP containing a %s", async (_, zip, message) => {
  const bytes = zip();
  const { request } = mockGitHub(bytes);
  await expect(retrieveReleaseArtifact(input(bytes), checkout, token, request)).rejects.toThrow(message);
});

test("a valid service and ZIP digest cannot substitute for the independent manifest digest", async () => {
  const { request } = mockGitHub(cleanZip);
  const expected = input(cleanZip);
  await expect(retrieveReleaseArtifact({ ...expected, manifestSha256: expected.zipSha256 }, checkout, token, request)).rejects.toThrow(
    "Release manifest SHA-256 changed since retention",
  );
});
