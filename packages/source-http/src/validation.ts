import { type ParsedResolvedPlan, parseResolvedPlan, type Result } from "@pylons/contracts";
import type { HttpPlanReadFailure, HttpSourceOptions, MetadataGrant, MetadataRequest } from "./types.js";

export type ReadFailure = HttpPlanReadFailure | { readonly code: "not-found" };
export function failure(code: ReadFailure["code"]): Result<never, ReadFailure> {
  return { success: false, error: { code } };
}
export function validOptions(options: HttpSourceOptions): boolean {
  return (
    Number.isSafeInteger(options.maxResponseBytes) &&
    options.maxResponseBytes > 0 &&
    Number.isFinite(options.timeoutMilliseconds) &&
    options.timeoutMilliseconds > 0
  );
}
export function isProvenanceId(value: unknown): value is string {
  // Match Contracts' canonical provenance identifiers without importing its private reader.
  return typeof value === "string" && value.length <= 256 && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value);
}
export function readDeadline(grant: MetadataGrant, started: number): number | undefined {
  const { sourceId, authorizedUntil, maxFreshnessMilliseconds } = grant;
  if (!isProvenanceId(sourceId) || !Number.isFinite(authorizedUntil)) return undefined;
  if (!Number.isFinite(maxFreshnessMilliseconds) || maxFreshnessMilliseconds <= 0) return undefined;
  const freshnessDeadline = started + maxFreshnessMilliseconds;
  const deadline = Math.min(authorizedUntil, freshnessDeadline);
  return Number.isFinite(freshnessDeadline) && deadline > started ? deadline : undefined;
}
export function withinReadWindow(now: number, previous: number, deadline: number): boolean {
  return Number.isFinite(now) && now >= previous && now < deadline;
}
export function withinBytes(body: string, limit: number): boolean {
  let bytes = 0;
  for (const character of body) {
    const point = character.codePointAt(0) ?? 0;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes > limit) return false;
  }
  return true;
}
export function validatePlan(body: string, request: MetadataRequest, sourceId: string): Result<ParsedResolvedPlan, ReadFailure> {
  let input: unknown;
  try {
    input = JSON.parse(body);
  } catch {
    return failure("invalid-plan");
  }
  const parsed = parseResolvedPlan(input);
  if (!parsed.success) return failure("invalid-plan");
  const { provenance } = parsed.data;
  if (provenance.sourceId !== sourceId || provenance.authorizationId !== request.context.authorizationId) return failure("unavailable");
  return parsed;
}
