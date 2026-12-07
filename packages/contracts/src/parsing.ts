import { parseDeclaration } from "./declaration-input.js";
import type { ConfigSideband, InstallationInventory } from "./installation.js";
import { readConfig, readInventory } from "./installation-reader.js";
import type { ResolvedPlan } from "./plan.js";
import { readPlan } from "./plan-reader.js";

declare const parsedPlan: unique symbol;
export type ParsedResolvedPlan = ResolvedPlan & { readonly [parsedPlan]: true };

// Identity proof belongs to this module instance, not to the wire object.
const parsedPlans = new WeakSet<object>();
const rememberPlan = parsedPlans.add.bind(parsedPlans);
const hasPlan = parsedPlans.has.bind(parsedPlans);

export function isParsedResolvedPlan(value: unknown): value is ParsedResolvedPlan {
  return typeof value === "object" && value !== null && hasPlan(value);
}

function recognize(plan: ResolvedPlan): asserts plan is ParsedResolvedPlan {
  rememberPlan(plan);
}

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
export function parseResolvedPlan(input: unknown): Result<ParsedResolvedPlan, ParseFailure> {
  return parseDeclaration(input, (snapshot, path) => {
    const plan = readPlan(snapshot, path);
    recognize(plan);
    return plan;
  });
}
