import type { Clock, VerifiedContext } from "@pylons/contracts";

export const localContext: VerifiedContext = {
  scope: { hostId: "title-editor", tenantId: "local-example" },
  authorizationId: "local-discovery",
};

export const localClock: Clock = {
  now: () => Date.now(),
  schedule(delay, callback) {
    const timer = setTimeout(callback, delay);
    return { dispose: () => clearTimeout(timer) };
  },
};

export function matchesContext(actual: VerifiedContext, expected: VerifiedContext): boolean {
  return (
    actual.scope.hostId === expected.scope.hostId && actual.scope.tenantId === expected.scope.tenantId && actual.authorizationId === expected.authorizationId
  );
}
