import { join } from "node:path";
import { candidateVersion } from "../candidate-version.js";
import {
  contractsManifest,
  coreManifest,
  loaderManifest,
  sourceManifest,
  validateContractsManifest,
  validateCoreManifest,
  validateLoaderManifest,
  validateSourceManifest,
} from "../package-policy.js";
import { FoundationError, record } from "../policy.js";

const packages = [
  { directory: "contracts", manifest: contractsManifest, validate: validateContractsManifest },
  { directory: "core", manifest: coreManifest, validate: validateCoreManifest },
  { directory: "source-http", manifest: sourceManifest, validate: validateSourceManifest },
  { directory: "loader-mf", manifest: loaderManifest, validate: validateLoaderManifest },
];

export async function checkApprovedVersions(approval: string, readManifest: (directory: string) => Promise<unknown>): Promise<string> {
  const pairs = approval.trim().split(/\s+/);
  const expected = new Set(packages.map(({ manifest }) => `${manifest.name}@${candidateVersion}`));
  if (pairs.length !== expected.size || new Set(pairs).size !== expected.size || pairs.some((pair) => !expected.has(pair))) {
    throw new FoundationError(`approved_versions must name exactly four distinct scoped Pylons packages at ${candidateVersion}`);
  }
  for (const { directory, manifest, validate } of packages) {
    if (manifest.version !== candidateVersion) throw new FoundationError(`Approved version does not match policy for ${manifest.name}`);
    const source = await readManifest(directory);
    validate(source);
    const dependencies = record(source).dependencies;
    const siblingEdges = Object.entries(dependencies === undefined ? {} : record(dependencies)).filter(([name]) => name.startsWith("@pylons/"));
    const expectedEdges = directory === "contracts" ? [] : [["@pylons/contracts", candidateVersion]];
    if (JSON.stringify(siblingEdges) !== JSON.stringify(expectedEdges)) throw new FoundationError(`Unexpected sibling edges for ${manifest.name}`);
  }
  return candidateVersion;
}

async function run(): Promise<void> {
  try {
    if (Bun.version !== "1.4.2") throw new FoundationError("Bun 1.4.2 is required; no runtime fallback");
    const [event, supplied] = process.argv.slice(2);
    if (process.argv.length !== 4 || supplied === undefined || (event !== "pull_request" && event !== "workflow_dispatch")) {
      throw new FoundationError("Expected a release event and approved_versions argument");
    }
    const approval = event === "pull_request" ? packages.map(({ manifest }) => `${manifest.name}@${candidateVersion}`).join(" ") : supplied;
    const version = await checkApprovedVersions(approval, (directory) => Bun.file(join("packages", directory, "package.json")).json());
    console.log(version);
  } catch (error) {
    console.error(`RC version preflight failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (import.meta.main) await run();
