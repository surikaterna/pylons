import assert from "node:assert/strict";
import { verifyBundle } from "../tests/quickstart/bundle-inputs.js";
import { candidateVersion } from "./candidate-version.js";

export type SizeProfile = "historical-zod-baseline" | "lean-baseline" | "candidate";
export const sizeReleaseVersions = [...new Set(["0.1.0-rc.0", "0.1.0-rc.1", candidateVersion] as const)];
export type SizeVersion = typeof baselineSizeVersion | (typeof sizeReleaseVersions)[number];
export type SizeTarget = { profile: SizeProfile; version: SizeVersion };

const historicalBaseline = "627f590d636a1d19270760e7badc049c747775db";
export const baselineSizeVersion = "0.0.0";
export const installedPylons = ["contracts", "core", "loader-mf"] as const;
export const measuredPackages = ["contracts", "core", "source-http", "loader-mf"] as const;
export type MeasuredPackage = (typeof measuredPackages)[number];
const mfVendors = ["runtime", "runtime-core", "sdk", "error-codes"].map((name) => `@module-federation/${name}`);

export function selectSizeProfile(side: "before" | "after", revision: string): SizeProfile {
  // Only the recorded pre-cutover commit can use the Zod-positive profile.
  return side === "after" ? "candidate" : revision === historicalBaseline ? "historical-zod-baseline" : "lean-baseline";
}

export function parseSizeProfile(value: string | undefined): SizeProfile {
  assert(value === "historical-zod-baseline" || value === "lean-baseline" || value === "candidate", `Unknown size profile: ${value}`);
  return value;
}

export function parseSizeVersion(profile: SizeProfile, value: string | undefined): SizeVersion {
  if (value === baselineSizeVersion) return value;
  const release = sizeReleaseVersions.find((version) => value === version);
  assert(profile === "candidate" && release, `${profile}: unsupported size version: ${value}`);
  return release;
}

function packageDependencies(name: MeasuredPackage, { profile, version }: SizeTarget): Readonly<Record<string, string>> {
  if (name === "contracts") return profile === "historical-zod-baseline" ? { zod: expectedSizeRegistryVersion("zod") } : {};
  const contracts = { "@pylons/contracts": version };
  if (name !== "loader-mf") return contracts;
  return {
    ...contracts,
    "@module-federation/runtime": expectedSizeRegistryVersion("@module-federation/runtime"),
    "@module-federation/sdk": expectedSizeRegistryVersion("@module-federation/sdk"),
  };
}

export function verifySizePackage(manifest: unknown, name: MeasuredPackage, target: SizeTarget) {
  const label = `@pylons/${name}`;
  assert(manifest && typeof manifest === "object" && !Array.isArray(manifest), `${label}: expected manifest object`);
  assert("name" in manifest && manifest.name === label, `${label}: unexpected manifest name`);
  assert("version" in manifest && manifest.version === target.version, `${label}: expected manifest version ${target.version}`);
  for (const field of ["optionalDependencies", "peerDependencies", "bundleDependencies", "bundledDependencies"]) {
    assert(!Object.hasOwn(manifest, field), `${label}: unsupported ${field}`);
  }
  const dependencies = "dependencies" in manifest ? manifest.dependencies : {};
  const expected = packageDependencies(name, target);
  assert.deepEqual(dependencies, expected, `${label}: unexpected runtime dependencies`);
  return expected;
}

export function expectedSizeGraph(profile: SizeProfile): ReadonlySet<string> {
  return new Set([...installedPylons.map((name) => `@pylons/${name}`), ...mfVendors, ...(profile === "historical-zod-baseline" ? ["zod"] : [])]);
}

export function expectedSizeRegistryVersion(name: string): string {
  if (mfVendors.includes(name)) return "2.9.0";
  assert.equal(name, "zod", `Unexpected size registry package: ${name}`);
  return "3.25.76";
}

export function expectedSizeVersion(name: string, version: SizeVersion): string {
  return installedPylons.some((local) => name === `@pylons/${local}`) ? version : expectedSizeRegistryVersion(name);
}

export function assertSizeGraph(profile: SizeProfile, installed: readonly string[]): void {
  assert.deepEqual([...installed].sort(), [...expectedSizeGraph(profile)].sort(), `${profile}: unexpected installed package graph`);
}

export async function verifySizeEditorInputs(profile: SizeProfile, inputs: readonly string[]): Promise<void> {
  // The measured build already checks realpaths and installed package groups for every input, including historical Zod.
  const historicalZod = /^node_modules\/zod\/v3\/(?:[\w-]+\/)*[\w-]+\.js$/;
  const ordinary = profile === "historical-zod-baseline" ? inputs.filter((input) => !historicalZod.test(input)) : inputs;
  await verifyBundle(ordinary);
}
