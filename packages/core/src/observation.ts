import type { Diagnostic, LifecycleEvent, RuntimeSnapshot } from "@pylons/contracts";
import { createEventEmitter } from "./eventemitter.js";
import type { RuntimeServices } from "./types.js";

export interface Publication {
  readonly event: LifecycleEvent;
  readonly current?: () => boolean;
  readonly publishing?: () => void;
  // undefined: ordinary; false: tentative terminal; true: durable terminal.
  terminal?: boolean | undefined;
  batch?: object | undefined;
}

type Dispatch = (event: LifecycleEvent, current?: () => boolean, publishing?: () => void) => void;

class EventJournal {
  readonly #entries = new Set<Publication>();
  #pending: object | undefined;
  #collecting = 0;
  #delivering = false;

  readonly #dispatch: Dispatch;

  constructor(dispatch: Dispatch) {
    this.#dispatch = dispatch;
  }

  #flush(): void {
    if (this.#collecting || this.#delivering) return;
    this.#delivering = true;
    try {
      for (const entry of this.#entries) {
        if (entry.terminal === undefined) continue;
        if (!entry.terminal || entry.batch) break;
        // Remove before dispatch; reentry cannot interrupt or repeat this terminal fanout.
        this.#entries.delete(entry);
        this.#dispatch(entry.event);
      }
    } finally {
      this.#delivering = false;
    }
  }

  commit(entry: Publication): void {
    if (entry.terminal !== false || !this.#entries.has(entry)) return;
    if (entry.current?.() === false) {
      this.#entries.delete(entry);
      return;
    }
    entry.terminal = true;
    entry.publishing?.();
  }

  #publish(batch: object, current: () => boolean): void {
    if (this.#pending !== batch) return;
    this.#pending = undefined;
    // Secure valid terminal records before any callback can fence the batch.
    for (const entry of this.#entries) this.commit(entry);
    for (const entry of this.#entries) {
      if (!current()) break;
      if (entry.batch !== batch) continue;
      entry.batch = undefined;
      if (entry.terminal) this.#flush();
      else {
        this.#entries.delete(entry);
        this.#dispatch(entry.event, entry.current, entry.publishing);
      }
    }
  }

  emit(entry: Publication): void {
    if (!this.#pending && entry.terminal === undefined) {
      this.#dispatch(entry.event, entry.current, entry.publishing);
      return;
    }
    entry.batch = this.#pending;
    this.#entries.add(entry);
    if (this.#pending) return;
    this.commit(entry);
    this.#flush();
  }

  batch(): (current: () => boolean) => void {
    const batch = {};
    this.#pending = batch;
    return (current) => this.#publish(batch, current);
  }

  discard(): void {
    this.#pending = undefined;
    for (const entry of this.#entries) if (!entry.terminal) this.#entries.delete(entry);
  }

  collectTerminal(work: () => void): void {
    this.#collecting++;
    try {
      work();
    } finally {
      this.#collecting--;
      this.#flush();
    }
  }

  flushTerminal(): void {
    for (const entry of this.#entries) if (entry.terminal !== undefined) entry.batch = undefined;
    this.#flush();
  }
}

export function createObservation(options: RuntimeServices) {
  const emitter = createEventEmitter<RuntimeSnapshot>();
  const journal = new EventJournal((event, current, publishing) => {
    if (current?.() === false) return;
    publishing?.();
    try {
      options.observer.observe(event);
    } catch {
      /* Observer failures are isolated. */
    }
    if (event.kind === "state-changed") emitter.fire(event.snapshot, current);
  });
  return Object.assign(journal, {
    event: emitter.event,
    diagnose(code: Diagnostic["code"]): void {
      try {
        options.diagnostics.write({ level: "warn", code });
      } catch {
        /* Diagnostics are not authority. */
      }
    },
    dispose: emitter.dispose,
  });
}

export type Observation = ReturnType<typeof createObservation>;
