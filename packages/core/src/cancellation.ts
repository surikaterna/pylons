import type { Cancellation, Disposable } from "@pylons/contracts";
import { createEventEmitter } from "./eventemitter.js";

export function disposeSafely(handle: Disposable | undefined): void {
  try {
    handle?.dispose();
  } catch {
    // A host cleanup failure must not override settlement or skip other cleanup.
  }
}

export class CancellationSource implements Cancellation {
  readonly #emitter = createEventEmitter<void>();
  #cancelledState = false;
  readonly #subscriptions: Disposable[] = [];
  readonly onCancel = this.#emitter.event;
  get cancelled(): boolean {
    return this.#cancelledState;
  }

  constructor(parents: readonly Cancellation[] = []) {
    try {
      for (const parent of parents) {
        if (this.#cancelledState) break;
        this.#link(parent);
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  #link(parent: Cancellation): void {
    if (parent.cancelled) {
      this.cancel();
      return;
    }
    const subscription = parent.onCancel(() => this.cancel());
    if (this.#cancelledState) disposeSafely(subscription);
    else this.#subscriptions.push(subscription);
  }

  cancel(): void {
    if (this.#cancelledState) return;
    this.#cancelledState = true;
    this.#emitter.fire();
    this.dispose();
  }

  dispose(): void {
    for (const subscription of this.#subscriptions.splice(0)) disposeSafely(subscription);
    this.#emitter.dispose();
  }
}
