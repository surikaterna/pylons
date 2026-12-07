import type { CatalogFailure } from "@pylons/contracts";
import type { HttpPlanReadFailure } from "@pylons/source-http";
import type { Tenant } from "./domain.js";
import type { HostClock } from "./lifetime.js";

export interface SourceOutcome {
  readonly operationId: string;
  readonly scope: Tenant;
  readonly operation: "plan" | "catalog";
  readonly at: number;
  readonly code: "ok" | HttpPlanReadFailure["code"] | CatalogFailure["code"];
}

let operationSequence = 0;

export function sourceOperation(scope: Tenant, operation: SourceOutcome["operation"], clock: HostClock) {
  const operationId = `source-${++operationSequence}`;
  return (code: SourceOutcome["code"]): SourceOutcome => ({ operationId, scope, operation, at: clock.now(), code });
}

export function sourceGuidance(code: SourceOutcome["code"]): string {
  if (code === "invalid-plan") return "Invalid metadata. Restart the demo fixture from this rebuilt worktree and use its printed fixture origin.";
  if (code === "invalid-definition") return "Invalid catalog metadata; rebuild and restart the demo fixture.";
  if (code === "unavailable") return "Metadata read unavailable; check the fixture origin, connectivity and read grant.";
  if (code === "not-found") return "Definition not found in the authorized catalog.";
  if (code === "cancelled") return "Metadata operation cancelled.";
  return "Metadata read succeeded; this does not imply executable readiness.";
}
