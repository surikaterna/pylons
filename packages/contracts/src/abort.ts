import type { Cancellation } from "./cancellation.js";

interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

/** Late subscribers are notified synchronously without retaining a listener. */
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

      let active = true;
      function dispose() {
        if (!active) return;
        active = false;
        signal.removeEventListener("abort", notify);
      }
      function notify() {
        if (!active || !signal.aborted) return;
        dispose();
        listener();
      }

      signal.addEventListener("abort", notify);
      return { dispose };
    },
  };
}
