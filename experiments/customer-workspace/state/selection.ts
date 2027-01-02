export type CustomerId = 1 | 2;
export type Selection = Readonly<{ customerId: CustomerId; revision: number }>;
type Result = IteratorResult<Selection, undefined>;
export interface Details extends AsyncIterableIterator<Selection, undefined> {
  return(): Promise<Result>;
}

const done: Result = Object.freeze({ done: true, value: undefined });

// Private fixture seams: hold acquisition or a captured snapshot independently.
export type Probe = {
  setup?(): Promise<void>;
  sample?(): Promise<void>;
  returned?(): void;
};

class Owner {
  current: Selection;
  readonly listeners = new Set<() => void>();
  readonly readers = new Set<() => void>();
  readonly setups = new Set<Promise<void>>();
  readonly lateFailures: unknown[] = [];
  acquired = 0;
  returned = 0;
  disposed = false;
  readonly probe: Probe;

  constructor(probe: Probe, initial?: Selection) {
    this.probe = probe;
    const { customerId, revision } = initial ?? { customerId: 1, revision: 0 };
    this.current = Object.freeze({ customerId, revision });
  }

  beginSetup() {
    // Register before the setup hook can reenter disposal.
    const finished = Promise.withResolvers<void>();
    this.setups.add(finished.promise);
    return () => {
      this.setups.delete(finished.promise);
      finished.resolve();
    };
  }

  async finishRetirement() {
    await Promise.all(this.setups);
    if (this.lateFailures.length) throw new AggregateError(this.lateFailures, "reader retirement failed");
  }

  releaseLate(detach: () => void) {
    try {
      detach();
    } catch (error) {
      this.lateFailures.push(error);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const errors: unknown[] = [];
    for (const close of this.readers) {
      try {
        close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "reader retirement failed");
  }

  acquire(notify: () => void) {
    this.acquired++;
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
      this.returned++;
      this.probe.returned?.();
    };
  }
}

function subscription(owner: Owner) {
  let dirty = true;
  let detach: (() => void) | undefined;
  let wake: (() => void) | undefined;
  let closed = owner.disposed;

  function notify() {
    dirty = true;
    wake?.();
    wake = undefined;
  }

  async function attach() {
    const finish = owner.beginSetup();
    try {
      await owner.probe.setup?.();
      detach = owner.acquire(notify);
      if (closed || owner.disposed) owner.releaseLate(detach);
    } finally {
      finish();
    }
  }

  return {
    close() {
      closed = true;
      wake?.();
      wake = undefined;
      detach?.();
    },
    async read(): Promise<Result> {
      if (!detach) await attach();
      if (closed || owner.disposed) return done;
      if (!dirty) {
        const change = Promise.withResolvers<void>();
        wake = change.resolve;
        await change.promise;
      }
      if (closed || owner.disposed) return done;
      // Clear before capturing so even a write during the read schedules another pull.
      dirty = false;
      const snapshot = owner.current;
      await owner.probe.sample?.();
      return closed || owner.disposed ? done : { done: false, value: snapshot };
    },
  };
}

function readFailure(error: unknown, close: () => void) {
  try {
    close();
    return error;
  } catch (cleanup) {
    return new AggregateError([error, cleanup], "read and cleanup failed");
  }
}

function observe(owner: Owner): Details {
  const source = subscription(owner);
  let closed = owner.disposed;
  let pending: PromiseWithResolvers<Result> | undefined;

  function close() {
    if (closed) return;
    closed = true;
    owner.readers.delete(close);
    pending?.resolve(done);
    pending = undefined;
    source.close();
  }

  async function pull() {
    try {
      const item = await source.read();
      pending?.resolve(owner.disposed ? done : item);
      pending = undefined;
    } catch (error) {
      const waiter = pending;
      pending = undefined;
      if (waiter) waiter.reject(readFailure(error, close));
    }
  }

  if (!closed) owner.readers.add(close);
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    next() {
      if (closed || owner.disposed) return Promise.resolve(done);
      if (pending) return Promise.reject(Error("concurrent pull"));
      const waiter = Promise.withResolvers<Result>();
      pending = waiter;
      void pull();
      return waiter.promise;
    },
    async return() {
      close();
      return done;
    },
  };
}

export function startChooser(probe: Probe = {}, initial?: Selection) {
  const owner = new Owner(probe, initial);
  let filter = "";
  function requireLive() {
    if (owner.disposed) throw Error("chooser disposed");
  }
  function select(customerId: CustomerId) {
    requireLive();
    if (owner.current.customerId === customerId) return;
    owner.current = Object.freeze({ customerId, revision: owner.current.revision + 1 });
    for (const notify of owner.listeners) notify();
  }
  const chooser = {
    get filter() {
      requireLive();
      return filter;
    },
    setFilter(text: string) {
      requireLive();
      filter = text;
    },
    select,
    async selectAfter(customerId: CustomerId, ready: Promise<void>) {
      requireLive();
      await ready;
      select(customerId);
    },
  };
  return {
    chooser,
    details: () => observe(owner),
    finishRetirement: () => owner.finishRetirement(),
    dispose() {
      owner.dispose();
      return owner.current;
    },
    counts: () => ({
      readers: owner.readers.size,
      listeners: owner.listeners.size,
      acquired: owner.acquired,
      returned: owner.returned,
    }),
  };
}
