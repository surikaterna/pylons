import type { Cancellation, Clock, InvocationContext, VerifiedContext } from "@pylons/contracts";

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

// The role is page-local; providers receive only cancellation.
export function localSession(currentSubject: () => string) {
  const isEditor = () => currentSubject() === "local-editor";
  function invocation(signal?: AbortSignal): InvocationContext | undefined {
    if (!isEditor()) return undefined;
    return {
      cancellation: signal ? signalCancellation(signal) : openCall,
    };
  }
  return { invocation, isEditor };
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
