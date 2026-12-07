import type { Cancellation, ParsedResolvedPlan, Result, VerifiedContext } from "@pylons/contracts";
import { type ReadLanes, readMetadata } from "./transport.js";
import type { HttpPlanReadFailure, HttpSourceOptions } from "./types.js";

const planLanes = new WeakMap<HttpSourceOptions, ReadLanes>();

/**
 * Read checked metadata, not permission to apply or execute it. A new read
 * with valid bounds and a live caller supersedes any pending plan read with the
 * same options object and authorization ID. Use separate options objects for
 * independent routes or hosts. The host still owns fencing across policy
 * changes and deciding whether to apply a result.
 */
export function readHttpPlan(
  options: HttpSourceOptions,
  context: VerifiedContext,
  cancellation: Cancellation,
): Promise<Result<ParsedResolvedPlan, HttpPlanReadFailure>> {
  let lanes = planLanes.get(options);
  if (!lanes) {
    lanes = new Map();
    planLanes.set(options, lanes);
  }
  return readMetadata(
    options,
    lanes,
    { kind: "plan", context },
    cancellation,
    (plan) => plan,
    (code) => (code === "not-found" ? "unavailable" : code),
  );
}
