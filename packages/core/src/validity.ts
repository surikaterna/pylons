import type { ResolvedPlan, VerifiedContext } from "@pylons/contracts";

export function validPlan(plan: ResolvedPlan, context: VerifiedContext, now: number): boolean {
  return (
    Number.isFinite(now) &&
    Number.isFinite(plan.inventory.validity.freshUntil) &&
    Number.isFinite(plan.inventory.validity.authorizedUntil) &&
    plan.provenance.sourceId.length > 0 &&
    plan.provenance.revision === plan.inventory.revision &&
    plan.provenance.authorizationId === context.authorizationId &&
    now < expiry(plan)
  );
}

export function expiry(plan: ResolvedPlan): number {
  return Math.min(plan.inventory.validity.freshUntil, plan.inventory.validity.authorizedUntil);
}
