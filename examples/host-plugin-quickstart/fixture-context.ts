import type { Cancellation, Clock, InvocationContext, VerifiedContext } from "@pylons/contracts";
import type { InvocationAuthority } from "@pylons/core";

export const localContext: VerifiedContext = {
  authorizationId: "local-editor-session",
};

export const openCall: Cancellation = { cancelled: false, onCancel: () => ({ dispose() {} }) };

function signalCancellation(signal: AbortSignal): Cancellation {
  return {
    get cancelled() {
      return signal.aborted;
    },
    onCancel(listener) {
      const cancel = () => listener();
      if (signal.aborted) listener();
      else signal.addEventListener("abort", cancel, { once: true });
      return { dispose: () => signal.removeEventListener("abort", cancel) };
    },
  };
}

// Local role switch demonstrates both checks, not an identity service.
export function localSession(currentSubject: () => string) {
  function invocation(signal?: AbortSignal): InvocationContext {
    const subjectId = currentSubject();
    return {
      principal: { subjectId },
      credential: { reference: localContext.authorizationId },
      transaction: { id: crypto.randomUUID() },
      cancellation: signal ? signalCancellation(signal) : openCall,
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
