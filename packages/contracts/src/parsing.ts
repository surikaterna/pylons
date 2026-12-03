import { parseDeclaration } from "./declaration-input.js";
import type { ConfigSideband, InstallationInventory } from "./installation.js";
import { readConfig, readInventory } from "./installation-reader.js";
import type { ResolvedPlan } from "./plan.js";
import { readPlan } from "./plan-reader.js";

export type Result<T, E> = { readonly success: true; readonly data: T } | { readonly success: false; readonly error: E };
export interface ValidationIssue {
  readonly path: readonly (string | number)[];
  readonly category: "syntax" | "coherence";
}
export interface ParseFailure {
  readonly code: "invalid-json" | "invalid-contract";
  readonly issues: readonly ValidationIssue[];
}

export function parseInstallationInventory(input: unknown): Result<InstallationInventory, ParseFailure> {
  return parseDeclaration(input, readInventory);
}
export function parseConfigSideband(input: unknown): Result<ConfigSideband, ParseFailure> {
  return parseDeclaration(input, readConfig);
}
export function parseResolvedPlan(input: unknown): Result<ResolvedPlan, ParseFailure> {
  return parseDeclaration(input, readPlan);
}
