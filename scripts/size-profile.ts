import assert from "node:assert/strict";
import { verifyBundle } from "../tests/quickstart/bundle-inputs.js";

export type SizeProfile = "historical-zod-baseline" | "lean-baseline" | "candidate";

const historicalBaseline = "627f590d636a1d19270760e7badc049c747775db";
export const installedPylons = ["contracts", "core", "loader-mf"] as const;
export const measuredPackages = ["contracts", "core", "source-http", "loader-mf"] as const;
const mfVendors = ["runtime", "runtime-core", "sdk", "error-codes"].map((name) => `@module-federation/${name}`);

export function selectSizeProfile(side: "before" | "after", revision: string): SizeProfile {
  // Only the recorded pre-cutover commit can use the Zod-positive profile.
  return side === "after" ? "candidate" : revision === historicalBaseline ? "historical-zod-baseline" : "lean-baseline";
}

export function parseSizeProfile(value: string | undefined): SizeProfile {
  assert(value === "historical-zod-baseline" || value === "lean-baseline" || value === "candidate", `Unknown size profile: ${value}`);
  return value;
}

export function expectedSizeGraph(profile: SizeProfile): ReadonlySet<string> {
  return new Set([...installedPylons.map((name) => `@pylons/${name}`), ...mfVendors, ...(profile === "historical-zod-baseline" ? ["zod"] : [])]);
}

export function expectedSizeVersion(name: string): string {
  return mfVendors.includes(name) ? "2.9.0" : name === "zod" ? "3.25.76" : "0.0.0";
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
