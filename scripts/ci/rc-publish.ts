import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { checkCheckout, checkSourceApproval, type PublishTools, type RetainedInput, readPackedManifest, stageRetained, verifyTools } from "./rc-publish-io.js";
import {
  type Approval,
  checkPackedManifest,
  type Environment,
  type PublishPackage,
  publishEnvironment,
  publishPackages,
  registry,
} from "./rc-publish-policy.js";
import { assertRegistryVersionMissing, type RegistryRequest } from "./rc-publish-registry.js";

type PublishInput = Approval & { checkout: string; retained: RetainedInput; tools: PublishTools };
type Invocation = { args: string[]; cwd: string; env: Record<string, string> };
type Readers = {
  checkout: typeof checkCheckout;
  approval: typeof checkSourceApproval;
  retained: typeof stageRetained;
  packed: (path: string) => unknown | Promise<unknown>;
  tools: typeof verifyTools;
  registry: RegistryRequest;
  execute: (invocation: Invocation) => boolean | Promise<boolean>;
};

type Batch = { confirmed: string[]; uncertain: string[]; unattempted: string[] };

function directRegistryRequest(url: URL, init: RequestInit): Promise<Response> {
  // Do not let ambient proxy or trust settings replace the anonymous public registry read.
  const overrides = /^(?:https?_proxy|all_proxy|node_tls_reject_unauthorized|node_extra_ca_certs|ssl_cert_file|ssl_cert_dir)$/i;
  assert(!Object.entries(process.env).some(([key, value]) => overrides.test(key) && value), "Registry preflight requires direct HTTPS and default TLS trust");
  return fetch(url, { ...init, tls: { rejectUnauthorized: true } });
}

export class PublishBatchError extends Error {
  constructor(
    reason: string,
    readonly batch: Batch,
  ) {
    super(reason);
  }
}

async function invocation(item: PublishPackage, tools: PublishTools, archive: string, jobEnv: Record<string, string>, scratch: string): Promise<Invocation> {
  const parent = join(scratch, item.directory);
  await mkdir(parent, { mode: 0o700 });
  const cwd = join(parent, "cwd");
  const home = join(parent, "home");
  const tmp = join(parent, "tmp");
  for (const path of [cwd, home, tmp]) await mkdir(path, { mode: 0o700 });
  const user = join(home, "user.npmrc");
  const global = join(home, "global.npmrc");
  for (const path of [user, global]) await writeFile(path, "", { flag: "wx", mode: 0o400 });
  return {
    cwd,
    env: { ...jobEnv, HOME: home, TMPDIR: tmp, PATH: dirname(tools.node.path) },
    args: [
      tools.node.path,
      tools.npm.path,
      "publish",
      archive,
      "--tag=rc",
      "--access=public",
      "--provenance",
      "--ignore-scripts",
      `--registry=${registry}`,
      "--fetch-retries=0",
      "--logs-max=0",
      "--no-update-notifier",
      `--prefix=${cwd}`,
      `--userconfig=${user}`,
      `--globalconfig=${global}`,
    ],
  };
}

async function prepare(input: PublishInput, env: Environment, readers: Readers, packages: PublishPackage[], scratch: string): Promise<Invocation[]> {
  const jobEnv = publishEnvironment(input, env);
  const version = packages[0]?.version;
  assert(version && version !== "0.1.0-rc.0", "Immutable RC0 is already published and lacks the required repository URL; do not repack or republish it");
  const source = await readers.checkout(input.checkout, input.approvedSha, env);
  await readers.approval(input.checkout, input, version);
  const snapshot = join(scratch, "release");
  const tarballs = join(snapshot, "tarballs");
  await mkdir(snapshot, { mode: 0o700 });
  await mkdir(tarballs, { mode: 0o700 });
  await readers.retained(input.retained, snapshot, packages, source);
  const commands: Invocation[] = [];
  for (const item of packages) {
    const archive = join(tarballs, item.filename);
    checkPackedManifest(await readers.packed(archive), item);
    commands.push(await invocation(item, input.tools, archive, jobEnv, scratch));
  }
  for (const item of packages) await assertRegistryVersionMissing(item, readers.registry);
  await readers.tools(input.tools);
  // Recheck the approved checkout as the final read gate, after network and tool checks.
  assert.deepEqual(await readers.checkout(input.checkout, input.approvedSha, env), source, "Release checkout changed during preflight");
  return commands;
}

export async function publishRc(input: PublishInput, env: Environment, readers: Readers): Promise<Batch> {
  const packages = publishPackages(input.approvedVersions);
  const batch: Batch = { confirmed: [], uncertain: [], unattempted: packages.map(({ identity }) => identity) };
  const scratch = await mkdtemp("/var/tmp/pylons-rc-publish-").catch(() => {
    throw new PublishBatchError("Could not create private release scratch", batch);
  });
  try {
    const commands = await prepare(input, env, readers, packages, scratch).catch((error: unknown) => {
      throw new PublishBatchError(error instanceof Error ? error.message : "RC preflight failed", batch);
    });
    for (const command of commands) {
      const identity = batch.unattempted.shift();
      assert(identity);
      batch.uncertain.push(identity);
      // Even a timeout or spawn failure can be ambiguous. Never retry or continue the batch.
      if (
        !(await Promise.resolve()
          .then(() => readers.execute(command))
          .catch(() => false))
      ) {
        throw new PublishBatchError("npm did not confirm the write; stop and reconcile manually before any new dispatch", batch);
      }
      batch.confirmed.push(identity);
      batch.uncertain.pop();
    }
    return batch;
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {
      throw new PublishBatchError("Could not remove private release scratch; inspect batch status before any new dispatch", batch);
    });
  }
}

async function run(): Promise<void> {
  assert.equal(Bun.version, "1.4.2", "Expected pinned Bun; no runtime fallback");
  const [directory, manifestSha256, node, nodeSha256, npm, npmSha256, extra] = process.argv.slice(2);
  assert(
    directory && manifestSha256 && node && nodeSha256 && npm && npmSha256 && extra === undefined,
    "Expected retained directory, manifest SHA-256, Node path and SHA-256, npm CLI path and SHA-256",
  );
  const { APPROVED_SHA: approvedSha = "", APPROVED_VERSIONS: approvedVersions = "", APPROVED_CHANNEL: approvedChannel = "" } = process.env;
  const batch = await publishRc(
    {
      approvedSha,
      approvedVersions,
      approvedChannel,
      checkout: process.cwd(),
      retained: { directory, manifestSha256 },
      tools: { node: { path: node, sha256: nodeSha256 }, npm: { path: npm, sha256: npmSha256 } },
    },
    process.env,
    {
      checkout: checkCheckout,
      approval: checkSourceApproval,
      retained: stageRetained,
      packed: readPackedManifest,
      tools: verifyTools,
      registry: directRegistryRequest,
      execute: ({ args, cwd, env }) => Bun.spawnSync(args, { cwd, env, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 180_000 }).success,
    },
  );
  console.log(JSON.stringify(batch));
}

if (import.meta.main) {
  try {
    await run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "RC publication failed");
    if (error instanceof PublishBatchError) console.error(JSON.stringify(error.batch));
    process.exitCode = 1;
  }
}
