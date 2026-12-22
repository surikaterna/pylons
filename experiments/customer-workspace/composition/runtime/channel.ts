import type { Cancellation, Provider } from "@pylons/contracts";
import type { ImplementationRef } from "../implementation.ts";

type Owned<T> = { implementation: T; dispose: () => void };
export type Factory<T> = () => Owned<T>;
export type Offer<T> = (factory: Factory<T>) => boolean;

function stage<T>(current: () => boolean) {
  let attempted = false;
  let invalid = false;
  let staged: Factory<T> | undefined;
  const offer: Offer<T> = (factory) => {
    if (attempted) {
      invalid = true;
      return false;
    }
    // Authority checks can reenter offer and invalidate the entire handshake.
    attempted = true;
    if (typeof factory !== "function" || !current() || invalid) return false;
    staged = factory;
    return true;
  };
  return {
    offer,
    take() {
      const factory = staged;
      staged = undefined;
      return invalid ? undefined : factory;
    },
  };
}

// Only the admitted adapter opens the synchronous offer window. A retained
// callback cannot contribute while its asynchronous acknowledgement is pending.
export function channel<T>(ref: ImplementationRef<T>) {
  const capability = Object.freeze({ capabilityId: `private.${ref.id}`, contractVersion: ref.version });
  const handshake = `${ref.id}@${ref.version}`;

  class Port {
    constructor(readonly enter: (provide: (offer: Offer<T>) => Promise<boolean>) => Promise<boolean>) {}
  }

  function provider(provide: (offer: Offer<T>, cancellation: Cancellation) => Promise<boolean>): Provider {
    return {
      async invoke(input, { hostContext, cancellation }) {
        if (input !== handshake || !(hostContext instanceof Port)) return { success: false, error: { code: "invalid-input" } };
        const accepted = await hostContext.enter((offer) => provide(offer, cancellation));
        return { success: true, data: accepted === true ? handshake : null };
      },
    };
  }

  function request(current: () => boolean) {
    let entered = false;
    let open = false;
    const pending = stage<T>(current);
    const hostContext = Object.freeze(
      new Port((provide) => {
        if (entered || !current()) throw Error("closed port");
        entered = open = true;
        try {
          return provide((factory) => open && pending.offer(factory));
        } finally {
          open = false;
        }
      }),
    );
    return {
      hostContext,
      finish() {
        entered = true;
        return pending.take();
      },
    };
  }
  return { capability, ref, handshake, provider, request };
}
