import type { Cancellation, Clock, Disposable } from "@pylons/contracts";

export type Boundary<T> = { readonly kind: "value"; readonly value: T } | { readonly kind: "cancelled" | "timeout" | "failed" };

function release(handle: Disposable | undefined): void {
  try {
    handle?.dispose();
  } catch {
    // A host cleanup failure must not override the latched outcome or skip other cleanup.
  }
}

export function bounded<T>(
  work: () => Promise<T>,
  clock: Clock,
  duration: number | undefined,
  cancellation?: Cancellation,
  onTimeout?: () => void,
): Promise<Boundary<T>> {
  return new Promise((resolve) => {
    if (cancellation?.cancelled) return resolve({ kind: "cancelled" });
    let early: Boundary<T> | undefined;
    // Latch during registration so even a late-returned handle is disposed before delivery.
    let finish = (result: Boundary<T>): void => {
      early ??= result;
    };
    const timer = duration === undefined ? undefined : clock.schedule(duration, () => finish({ kind: "timeout" }));
    const cancel = () => finish({ kind: "cancelled" });
    const subscription = early ? undefined : cancellation?.onCancel(cancel);
    finish = (result) => {
      finish = () => {};
      release(timer);
      release(subscription);
      if (result.kind === "timeout") onTimeout?.();
      resolve(result);
    };
    if (early) return finish(early);
    if (cancellation?.cancelled) return cancel();
    try {
      work().then(
        (value) => finish({ kind: "value", value }),
        () => finish({ kind: "failed" }),
      );
    } catch {
      finish({ kind: "failed" });
    }
  });
}
