import type { Clock, OwnedResource, ResourceOwnership } from "@pylons/contracts";
import { bounded } from "./boundary.js";

export interface RetirementOwner {
  trackRetirement(cleanup: Promise<boolean>): void;
}

export class OwnedResources implements ResourceOwnership {
  // Factories receive this port directly, so host state must stay runtime-private.
  readonly #resources = new Map<OwnedResource, Promise<boolean> | undefined>();
  #closed = false;
  readonly #clock: Clock;
  readonly #duration: number;
  readonly #failed: () => void;
  readonly #owner: RetirementOwner;

  constructor(clock: Clock, duration: number, failed: () => void, owner: RetirementOwner) {
    this.#clock = clock;
    this.#duration = duration;
    this.#failed = failed;
    this.#owner = owner;
  }

  own(resource: OwnedResource): void {
    if (this.#resources.has(resource)) return;
    this.#resources.set(resource, undefined);
    if (this.#closed) void this.#clean(resource);
  }

  #clean(resource: OwnedResource): Promise<boolean> {
    const existing = this.#resources.get(resource);
    if (existing) return existing;
    let start = () => {};
    const work = new Promise<boolean>((resolve) => {
      start = () => {
        void bounded(async () => (await resource.cleanup()).success, this.#clock, this.#duration).then((result) => {
          const success = result.kind === "value" && result.value;
          if (!success) this.#failed();
          resolve(success);
        });
      };
    });
    // Shutdown may reenter through the resource before its cleanup returns.
    this.#resources.set(resource, work);
    this.#owner.trackRetirement(work);
    start();
    return work;
  }

  close(): Promise<boolean> {
    this.#closed = true;
    return Promise.all([...this.#resources.keys()].map((resource) => this.#clean(resource))).then((results) => results.every(Boolean));
  }
}
