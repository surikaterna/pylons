import type { Cancellation } from "./cancellation.js";

interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

declare const AbortSignal: {
  prototype: AbortSignalLike;
  any?: (signals: AbortSignalLike[]) => AbortSignalLike;
};

const dependents = new WeakMap<AbortSignalLike, AbortSignalLike>();

function notificationTarget(signal: AbortSignalLike): AbortSignalLike {
  const cached = dependents.get(signal);
  if (cached) return cached;
  try {
    if (typeof AbortSignal === "undefined" || !AbortSignal.any) return signal;
    // Brand-check even across realms: some implementations accept structural
    // inputs to any() without actually forwarding their aborts.
    const getter = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted")?.get;
    if (!getter) return signal;
    getter.call(signal);
    const dependent = AbortSignal.any([signal]);
    dependents.set(signal, dependent);
    return dependent;
  } catch {
    return signal;
  }
}

/**
 * Late subscribers are notified synchronously. Native AbortSignal.any isolates
 * notifications from stopImmediatePropagation on the original signal.
 * Structural signals and runtimes without compatible native support must
 * deliver abort events to each listener; suppression can prevent notification
 * but does not affect the live cancelled flag.
 */
export function fromAbortSignal(signal: AbortSignalLike): Cancellation {
  return {
    get cancelled() {
      return signal.aborted;
    },
    onCancel(listener) {
      if (signal.aborted) {
        listener();
        return { dispose() {} };
      }

      const target = notificationTarget(signal);
      let registering = true;
      let active = true;
      function dispose() {
        if (!active) return;
        active = false;
        target.removeEventListener("abort", notify);
      }
      function notify() {
        if (registering || !active || !signal.aborted) return;
        dispose();
        listener();
      }

      // Registration may abort and even call notify before storing it.
      try {
        target.addEventListener("abort", notify);
        registering = false;
        notify();
      } catch (error) {
        dispose();
        throw error;
      }
      return { dispose };
    },
  };
}
