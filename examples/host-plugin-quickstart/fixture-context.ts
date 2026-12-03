import type { Cancellation, Clock, InvocationContext, VerifiedContext } from "@pylons/contracts";
import type { InvocationAuthority } from "@pylons/core";

export const localContext: VerifiedContext = {
  authorizationId: "local-editor-session",
};

export const openCall: Cancellation = { cancelled: false, onCancel: () => ({ dispose() {} }) };

// Local role switch demonstrates both checks, not an identity service.
export function localSession(currentSubject: () => string) {
  function invocation(): InvocationContext {
    const subjectId = currentSubject();
    return {
      principal: { subjectId },
      credential: { reference: localContext.authorizationId },
      transaction: { id: crypto.randomUUID() },
      cancellation: openCall,
    };
  }
  function canRun(context: VerifiedContext, request: InvocationContext): boolean {
    return (
      matchesContext(context, localContext) &&
      currentSubject() === "local-editor" &&
      request.principal.subjectId === currentSubject() &&
      request.credential.reference === context.authorizationId
    );
  }
  const authority: InvocationAuthority = {
    async authorize({ verifiedContext, invocation }) {
      return { kind: canRun(verifiedContext, invocation) ? "allow" : "deny" };
    },
  };
  return { invocation, canRun, authority };
}

export const localClock: Clock = {
  now: () => Date.now(),
  schedule(delay, callback) {
    const timer = setTimeout(callback, delay);
    return { dispose: () => clearTimeout(timer) };
  },
};

export function matchesContext(actual: VerifiedContext, expected: VerifiedContext): boolean {
  return actual.authorizationId === expected.authorizationId;
}
