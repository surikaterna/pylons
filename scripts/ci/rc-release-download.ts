import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { record } from "../policy.js";
import { readRetentionSource } from "../size-retention.js";
import { verifyReleaseArtifacts } from "./rc-release-artifacts.js";
import { extractReleaseZip } from "./rc-release-zip.js";

const repository = "surikaterna/pylons";
const api = `https://api.github.com/repos/${repository}/actions`;
const baselineCommit = "67c049155399370af1012ecbb38b2c57e80ccc30";

type DownloadInput = {
  repo: string;
  run: string;
  attempt: string;
  sourceSha: string;
  id: string;
  zipSha256: string;
  manifestSha256: string;
};
type Request = (url: URL, init: RequestInit) => Promise<Response>;

function checkInputs(input: DownloadInput): void {
  assert(input.repo === repository, "Expected the canonical release repository");
  for (const id of [input.run, input.attempt, input.id]) {
    assert(/^[1-9][0-9]*$/.test(id) && Number.isSafeInteger(Number(id)), "Expected positive decimal run, attempt and artifact IDs");
  }
  assert(input.sourceSha.length === 40 && !/[^0-9a-f]/.test(input.sourceSha), "Expected a full lowercase release source SHA");
  for (const digest of [input.zipSha256, input.manifestSha256]) {
    assert(digest.length === 64 && !/[^0-9a-f]/.test(digest), "Expected independent lowercase ZIP and manifest SHA-256 digests");
  }
}

function githubClient(token: string, request: Request) {
  assert(token.length > 0 && !/[\s]/.test(token), "Expected a GitHub read token in GH_TOKEN");
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  const get = (url: URL, authenticated: boolean) =>
    request(url, { ...(authenticated ? { headers } : {}), redirect: "manual", signal: AbortSignal.timeout(60_000) });

  return {
    async metadata(path: string) {
      try {
        const response = await get(new URL(`${api}/${path}`), true);
        assert(response.status === 200);
        return record(await response.json());
      } catch {
        throw new Error("Could not read GitHub release metadata");
      }
    },
    async zip(path: string) {
      try {
        const response = await get(new URL(`${api}/${path}/zip`), true);
        const location = response.headers.get("location");
        assert(response.status === 302 && location);
        const url = new URL(location);
        assert(url.protocol === "https:" && !url.username && !url.password);
        // The signed URL needs no GitHub credentials. Never forward the token or log the URL.
        const download = await get(url, false);
        assert(download.status === 200);
        return await download.arrayBuffer();
      } catch {
        throw new Error("Could not download the GitHub release ZIP by ID");
      }
    },
  };
}

function checkRun(run: Record<string, unknown>, input: DownloadInput): void {
  // The consumer runs before its own workflow has a conclusion.
  assert(
    run.id === Number(input.run) &&
      run.run_attempt === Number(input.attempt) &&
      run.event === "workflow_dispatch" &&
      run.head_branch === "develop" &&
      run.head_sha === input.sourceSha,
    "Unexpected release run, attempt, dispatch ref or source",
  );
}

function checkArtifact(artifact: Record<string, unknown>, input: DownloadInput): void {
  const run = record(artifact.workflow_run);
  assert(artifact.id === Number(input.id) && artifact.name === `checked-packages-${input.run}-${input.attempt}`, "Unexpected release artifact ID or name");
  assert(run.id === Number(input.run) && run.head_sha === input.sourceSha, "Unexpected release artifact run or source");
  assert(artifact.expired === false, "Release artifact is expired or has no expiry status");
  assert(artifact.digest === `sha256:${input.zipSha256}`, "Unexpected GitHub release artifact digest");
}

export async function retrieveReleaseArtifact(input: DownloadInput, checkout: string, token: string, request: Request = fetch): Promise<string> {
  checkInputs(input);
  const client = githubClient(token, request);
  const source = readRetentionSource(checkout, input.sourceSha);
  checkRun(await client.metadata(`runs/${input.run}/attempts/${input.attempt}`), input);
  const path = `artifacts/${input.id}`;
  checkArtifact(await client.metadata(path), input);
  const bytes = await client.zip(path);
  const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  assert(digest === input.zipSha256, "Downloaded release ZIP SHA-256 mismatch");

  const scratch = await mkdtemp("/var/tmp/pylons-rc-download-");
  const zip = join(scratch, "artifact.zip");
  const directory = join(scratch, "release");
  try {
    await writeFile(zip, Buffer.from(bytes), { flag: "wx", mode: 0o600 });
    await extractReleaseZip(zip, directory);
    await verifyReleaseArtifacts(directory, { manifestSha256: input.manifestSha256, source, baselineCommit });
    await rm(zip);
    return directory;
  } catch (error) {
    await rm(scratch, { recursive: true, force: true });
    throw error;
  }
}

if (import.meta.main) {
  assert.equal(Bun.version, "1.4.2", "Expected pinned Bun; no runtime fallback");
  const [id, zipSha256, manifestSha256, extra] = process.argv.slice(2);
  assert(id && zipSha256 && manifestSha256 && extra === undefined, "Expected artifact ID, ZIP SHA-256 and manifest SHA-256");
  const { GITHUB_REPOSITORY: repo = "", GITHUB_RUN_ID: run = "", GITHUB_RUN_ATTEMPT: attempt = "", GITHUB_SHA: sourceSha = "", GH_TOKEN = "" } = process.env;
  delete process.env.GH_TOKEN;
  console.log(await retrieveReleaseArtifact({ repo, run, attempt, sourceSha, id, zipSha256, manifestSha256 }, process.cwd(), GH_TOKEN));
}
