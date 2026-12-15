import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { capture } from "./pack-check.js";
import { run } from "./process.js";
import { installSizeConsumer, installSizeWorkspace, readSizeManifests } from "./size-install.js";
import { baselineSizeVersion, measuredPackages, parseSizeVersion, type SizeTarget, selectSizeProfile, sizeReleaseVersions } from "./size-profile.js";
import { reportSizeRepeats } from "./size-receipt.js";
import { assertRetentionHead, freshRetentionPath, readRetentionSource, retainedSizeVersion, retainSizeArtifacts } from "./size-retention.js";

const root = resolve(import.meta.dir, "..");
const example = "examples/host-plugin-quickstart";
const tools = [process.execPath, "node_modules/typescript/bin/tsc"];
const [before, after, flag, requestedVersion, retentionFlag, retentionPath, extra] = process.argv.slice(2);
assert(
  before &&
    after &&
    extra === undefined &&
    (flag === undefined || (flag === "--candidate-version" && requestedVersion !== undefined)) &&
    (retentionFlag === undefined || (retentionFlag === "--retain-artifacts" && retentionPath && requestedVersion === retainedSizeVersion)),
  `Usage: bun scripts/measure-size.ts <baseline revision> <candidate revision> [--candidate-version ${sizeReleaseVersions.join("|")}] [--retain-artifacts <fresh absolute directory> (requires --candidate-version ${retainedSizeVersion})]`,
);
const candidateVersion = parseSizeVersion("candidate", requestedVersion ?? baselineSizeVersion);
assert.equal(Bun.version, "1.4.2");
const resolveCommit = (revision: string) => capture(["git", "rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`], root).trim();
const baselineCommit = resolveCommit(before);
const candidateCommit = resolveCommit(after);
const parent = await realpath(process.env.PYLONS_SIZE_SCRATCH ?? "/tmp/opencode");
const retention = retentionPath && {
  output: await freshRetentionPath(retentionPath, root, parent),
  source: readRetentionSource(root, candidateCommit),
};
const scratch = await mkdtemp(join(parent, "pylons-size-"));
let scratchRemoved = false;

async function checkout(revision: string, cwd: string, target: SizeTarget) {
  const archive = join(cwd, "source.tar");
  run(["git", "archive", "--output", archive, revision], root);
  run(["tar", "-xf", archive], cwd);
  await rm(archive);
  const manifests = await readSizeManifests(cwd, target);
  const workspace = await installSizeWorkspace(cwd);
  assert.equal(capture([...tools, "--version"], cwd).trim(), "Version 5.9.3");
  return { ...workspace, manifests };
}

async function pack(cwd: string, tarballs: string) {
  await mkdir(tarballs);
  for (const name of measuredPackages) {
    run([...tools, "--project", `packages/${name}/tsconfig.build.json`], cwd);
    if (name === "source-http") run([...tools, "--project", "packages/source-http/tsconfig.fetch.json"], cwd);
    capture([process.execPath, "pm", "pack", "--destination", tarballs], join(cwd, "packages", name));
  }
}

async function build(revision: string, side: "before" | "after", attempt: number, target: SizeTarget) {
  const label = `${side}-${attempt}`;
  const cwd = join(scratch, `${label}-source`);
  const consumer = join(scratch, `${label}-consumer`);
  await mkdir(cwd);
  const { workspaceLock, workspaceLockSha256, manifests } = await checkout(revision, cwd, target);
  const tarballs = join(cwd, "tarballs");
  await pack(cwd, tarballs);
  await mkdir(consumer);
  const install = join(consumer, "install");
  const [slug, title] = await prepareApp(cwd, consumer, install);
  const packed = await installSizeConsumer(consumer, tarballs, workspaceLock, target, manifests);
  await copyMeasurementTools(consumer);
  const output = capture([process.execPath, "scripts/size-consumer.ts", install, slug, title, target.profile, target.version], consumer);
  const measurements: unknown = JSON.parse(output);
  return { receipt: JSON.stringify({ workspaceLockSha256, packed, measurements }), tarballs };
}

async function copyMeasurementTools(consumer: string) {
  for (const directory of ["scripts", "tests/quickstart"]) await mkdir(join(consumer, directory), { recursive: true });
  for (const file of [
    "scripts/size-consumer.ts",
    "scripts/size-budget.ts",
    "scripts/size-profile.ts",
    "scripts/candidate-version.ts",
    "tests/quickstart/bundle-inputs.ts",
  ]) {
    await copyFile(join(import.meta.dir, "..", file), join(consumer, file));
  }
}

async function prepareApp(cwd: string, consumer: string, install: string) {
  const app = join(cwd, example);
  // Use the revision's unchanged author pipeline, but serve only the ordinary app from the tarball install.
  await Bun.write(
    join(cwd, "prepare.ts"),
    `
import { buildAuthor } from "./${example}/build-author.js";
import { materializeInstall } from "./${example}/materialize-install.js";
import { buildRemote } from "./${example}/tools/build-remote.js";
const scratch = ${JSON.stringify(consumer)};
const slug = await buildAuthor(scratch);
await materializeInstall(scratch, slug);
await buildRemote("${example}/author/title-case/handler.ts", scratch + "/release", "title-case.js", "example_title_case");
`,
  );
  run([process.execPath, "prepare.ts"], cwd);
  const destination = join(consumer, example);
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(app, { withFileTypes: true })) {
    if (entry.isFile() && /\.(ts|html)$/.test(entry.name) && !["run.ts", "build-author.ts", "materialize-install.ts"].includes(entry.name))
      await copyFile(join(app, entry.name), join(destination, entry.name));
  }
  return [join(install, "artifacts/slugify-title.js"), join(consumer, "release/title-case.js")] as const;
}

async function measureSide(side: "before" | "after", revision: string) {
  const profile = selectSizeProfile(side, revision);
  const target = { profile, version: side === "after" ? candidateVersion : baselineSizeVersion };
  const first = await build(revision, side, 1, target);
  const second = await build(revision, side, 2, target);
  const evidence = reportSizeRepeats({ side, revision, ...target }, [first.receipt, second.receipt], (record) => console.log(JSON.stringify(record)));
  return { profile, evidence, tarballs: [first.tarballs, second.tarballs] as const };
}

try {
  const versions = {
    bun: Bun.version,
    compiler: "5.9.3",
    gzip: capture(["gzip", "--version"], root).split("\n", 1).join(""),
    brotli: capture(["brotli", "--version"], root).trim(),
  };
  console.log(JSON.stringify({ revisions: [baselineCommit, candidateCommit], ...versions }));
  const baseline = await measureSide("before", baselineCommit);
  const candidate = await measureSide("after", candidateCommit);
  if (retention)
    await retainSizeArtifacts(
      retention.output,
      candidate.tarballs,
      {
        source: retention.source,
        baseline: { commit: baselineCommit, profile: baseline.profile },
        baselineReceiptSha256: baseline.evidence.receiptSha256,
        candidate: candidate.evidence,
        tools: versions,
      },
      async () => {
        await rm(scratch, { recursive: true, force: true });
        scratchRemoved = true;
        assertRetentionHead(root, candidateCommit);
      },
    );
} finally {
  if (!scratchRemoved) await rm(scratch, { recursive: true, force: true });
}
