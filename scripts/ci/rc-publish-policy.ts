import assert from "node:assert/strict";
import { record, rejectRuntimeLinks } from "../policy.js";
import { measuredPackages } from "../size-profile.js";

export const registry = "https://registry.npmjs.org/";
export const repository = "surikaterna/pylons";
export const repositoryUrl = `git+https://github.com/${repository}.git`;
export const baselineCommit = "67c049155399370af1012ecbb38b2c57e80ccc30";
export const fullSha = /^[a-f0-9]{40}$/;
export const sha256 = /^[a-f0-9]{64}$/;
const ref = "refs/heads/develop";
const provenanceKeys = [
  "CI",
  "GITHUB_ACTIONS",
  "GITHUB_EVENT_NAME",
  "GITHUB_REF",
  "GITHUB_REPOSITORY",
  "GITHUB_REPOSITORY_ID",
  "GITHUB_REPOSITORY_OWNER_ID",
  "GITHUB_RUN_ID",
  "GITHUB_RUN_ATTEMPT",
  "GITHUB_SERVER_URL",
  "GITHUB_SHA",
  "GITHUB_WORKFLOW_REF",
  "RUNNER_ENVIRONMENT",
  "ACTIONS_ID_TOKEN_REQUEST_URL",
  "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
] as const;

export type Environment = Readonly<Record<string, string | undefined>>;
export type PublishPackage = { directory: (typeof measuredPackages)[number]; name: string; version: string; identity: string; filename: string };
export type Approval = { approvedSha: string; approvedVersions: string; approvedChannel: string };

export function publishPackages(approvedVersions: string): PublishPackage[] {
  const entries = approvedVersions.trim().split(/\s+/);
  const versions = new Set<string>();
  const packages = measuredPackages.map((directory) => {
    const name = `@pylons/${directory}`;
    const matches = entries.filter((entry) => entry.startsWith(`${name}@`));
    const identity = matches[0];
    assert(matches.length === 1 && identity, "Expected exactly one approval for each of the four public packages");
    const version = identity.slice(name.length + 1);
    assert(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-rc\.(?:0|[1-9]\d*)$/.test(version), "Expected an exact RC version");
    assert(version.length <= 64, "RC version is too long");
    versions.add(version);
    return { directory, name, version, identity, filename: `pylons-${directory}-${version}.tgz` };
  });
  assert(entries.length === packages.length && versions.size === 1, "Expected only the four public packages at the same RC version");
  return packages;
}

function assertOidc(env: Environment): void {
  const rawUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  assert(rawUrl && !/\s/.test(rawUrl), "Missing or invalid job OIDC URL");
  const url = URL.parse(rawUrl);
  assert(
    url?.protocol === "https:" &&
      url.hostname.endsWith(".actions.githubusercontent.com") &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.searchParams.has("audience"),
    "Expected a GitHub Actions job OIDC endpoint",
  );
  assert(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN && /^[\x21-\x7e]+$/.test(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN), "Missing or invalid job OIDC request token");
}

export function publishEnvironment(approval: Approval, env: Environment): Record<string, string> {
  assert(approval.approvedChannel === "rc", "Publication requires explicit approval for the rc channel");
  assert(env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_REF === ref, "Expected an explicit workflow_dispatch on develop");
  assert(fullSha.test(approval.approvedSha) && env.GITHUB_SHA === approval.approvedSha, "Approved SHA must equal the full event SHA");
  assert(
    env.GITHUB_REPOSITORY === repository &&
      env.GITHUB_SERVER_URL === "https://github.com" &&
      env.GITHUB_WORKFLOW_REF === `${repository}/.github/workflows/release.yml@${ref}`,
    "Expected the canonical release workflow and repository",
  );
  assert(env.CI === "true" && env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted", "Expected a GitHub-hosted Actions job");
  for (const key of ["GITHUB_REPOSITORY_ID", "GITHUB_REPOSITORY_OWNER_ID", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"]) {
    const value = env[key];
    assert(value && /^[1-9][0-9]*$/.test(value), `Missing or invalid job metadata: ${key}`);
  }
  assertOidc(env);
  return Object.fromEntries(provenanceKeys.map((key) => [key, env[key] ?? ""]));
}

function checkSiblingEdges(manifest: Record<string, unknown>, item: PublishPackage): void {
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta"]) {
    const map = manifest[field] === undefined ? {} : record(manifest[field]);
    const edges = Object.entries(map).filter(([name]) => name.startsWith("@pylons/"));
    const expected = field === "dependencies" && item.directory !== "contracts" ? [["@pylons/contracts", item.version]] : [];
    assert(JSON.stringify(edges) === JSON.stringify(expected), `Unexpected packed sibling edges: ${item.identity} (${field})`);
  }
  assert(manifest.bundleDependencies === undefined && manifest.bundledDependencies === undefined, `Unexpected bundled dependencies: ${item.identity}`);
}

export function checkPackedManifest(value: unknown, item: PublishPackage): void {
  const manifest = record(value);
  assert(manifest.name === item.name && manifest.version === item.version, `Packed identity does not match ${item.identity}`);
  assert(manifest.private === undefined || manifest.private === false, `Packed package is private: ${item.identity}`);
  // npm's publication metadata can prefer manifest.tag to the CLI defaultTag.
  assert(!Object.hasOwn(manifest, "tag"), `Unexpected top-level packed tag: ${item.identity}`);
  assert(record(manifest.repository).url === repositoryUrl, `Unexpected packed repository URL: ${item.identity}`);
  rejectRuntimeLinks(manifest);
  checkSiblingEdges(manifest, item);
  const safe = new Map<string, unknown>([
    ["registry", registry],
    ["tag", "rc"],
    ["access", "public"],
    ["provenance", true],
    ["ignore-scripts", true],
  ]);
  if (manifest.publishConfig === undefined) return;
  for (const [key, value] of Object.entries(record(manifest.publishConfig))) {
    assert(safe.has(key) && safe.get(key) === value, `Unsafe packed publishConfig: ${item.identity}`);
  }
}
