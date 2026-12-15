import type { Cancellation, Clock, Disposable } from "@pylons/contracts";
import { disposeSafely } from "./cancellation.js";

export type Boundary<T> =
  | { readonly kind: "value"; readonly value: T }
  | { readonly kind: "cancelled" | "timeout" }
  | { readonly kind: "failed"; readonly source?: "registration" | "work" };

export function bounded<T>(
  work: () => Promise<T>,
  clock: Clock,
  duration: number | undefined,
  cancellation?: Cancellation,
  onTimeout?: () => void,
): Promise<Boundary<T>> {
  return new Promise((resolve) => {
    let early: Boundary<T> | undefined;
    // Latch during registration so even a late-returned handle is disposed before delivery.
    let finish = (result: Boundary<T>): void => {
      early ??= result;
    };
    let timer: Disposable | undefined;
    let subscription: Disposable | undefined;
    const cancel = () => finish({ kind: "cancelled" });
    try {
      if (cancellation?.cancelled) return resolve({ kind: "cancelled" });
      if (duration !== undefined) timer = clock.schedule(duration, () => finish({ kind: "timeout" }));
      if (!early) subscription = cancellation?.onCancel(cancel);
      if (!early && cancellation?.cancelled) cancel();
    } catch {
      finish({ kind: "failed", source: "registration" });
    }
    finish = (result) => {
      finish = () => {};
      disposeSafely(timer);
      disposeSafely(subscription);
      if (result.kind === "timeout") onTimeout?.();
      resolve(result);
    };
    if (early) return finish(early);
    try {
      work().then(
        (value) => finish({ kind: "value", value }),
        () => finish({ kind: "failed", source: "work" }),
      );
    } catch {
      finish({ kind: "failed", source: "work" });
    }
  });
}
