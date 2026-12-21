import { createClientFactory } from "@scompr/client";
import { createContractToken, type ITransport } from "@scompr/core";

type Snapshot = Readonly<{ id: string; name: string; revision: number }>;
type Result = IteratorResult<Snapshot, undefined>;
export interface Feed extends AsyncIterableIterator<Snapshot, undefined> {
  return(): Promise<Result>;
}
const done: Result = Object.freeze({ done: true, value: undefined });
const token = createContractToken<{ watchCustomer(id: string): AsyncIterable<Snapshot> }>("customers");

type OpenFeed = (signal: AbortSignal) => Promise<Feed>;

async function openForTransport(open: OpenFeed, signal: AbortSignal): Promise<Feed> {
  try {
    return await open(signal);
  } catch (reason) {
    // scomp-result treats falsy rejection reasons as normal completion.
    throw reason || Error("feed setup failed", { cause: reason });
  }
}

export function watch(scope: AbortSignal, open: OpenFeed, check: () => void): Feed {
  const stop = new AbortController();
  const signal = AbortSignal.any([scope, stop.signal]);
  let upstream: Feed | undefined;
  let pending: ReturnType<typeof Promise.withResolvers<Result>> | undefined;
  function close() {
    pending?.resolve(done);
    pending = undefined;
    // The local source detaches synchronously. scomp-result.return alone misses unresolved setup.
    void upstream?.return();
  }
  signal.addEventListener("abort", close, { once: true });
  const transport: ITransport = {
    registerRoutes() {
      throw Error("fixed snapshot route");
    },
    close: () => stop.abort(),
    async invoke(route, id, options) {
      if (route !== `${token.name}.watchCustomer` || id !== "one" || options !== undefined) throw Error("unsupported feed");
      upstream = await openForTransport(open, signal);
      if (signal.aborted) close();
      return upstream;
    },
  };
  const proxy = createClientFactory()<typeof token.__contract>(transport, token);
  const iterator = proxy.watchCustomer("one")[Symbol.asyncIterator]();
  async function pull(waiter: ReturnType<typeof Promise.withResolvers<Result>>) {
    try {
      const item = await iterator.next();
      if (signal.aborted || item.done) return stop.abort();
      check();
      pending = undefined;
      waiter.resolve({ done: false, value: item.value });
    } catch (error) {
      waiter.reject(error);
      stop.abort();
    }
  }
  return facade(signal, stop, () => {
    if (pending) return Promise.reject(Error("concurrent pull"));
    const waiter = Promise.withResolvers<Result>();
    pending = waiter;
    void pull(waiter);
    return waiter.promise;
  });
}

function facade(signal: AbortSignal, stop: AbortController, next: () => Promise<Result>): Feed {
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    next() {
      return signal.aborted ? Promise.resolve(done) : next();
    },
    async return() {
      stop.abort();
      return done;
    },
  };
}

export class CustomerUpdates {
  readonly listeners = new Set<() => void>();
  acquired = 0;
  returned = 0;

  publish() {
    for (const notify of this.listeners) notify();
  }

  subscribe(read: () => Promise<Snapshot>): Feed {
    this.acquired++;
    let closed = false;
    let dirty = true;
    let wake: (() => void) | undefined;
    const notify = () => {
      dirty = true;
      wake?.();
    };
    const detach = () => {
      this.returned++;
      this.listeners.delete(notify);
      closed = true;
      wake?.();
    };
    const listeners = this.listeners;
    return {
      [Symbol.asyncIterator]() {
        return this;
      },
      async next() {
        if (closed) return done;
        // Observe commits before sampling; a write during authorization schedules another pull.
        listeners.add(notify);
        if (!dirty) {
          const change = Promise.withResolvers<void>();
          wake = change.resolve;
          await change.promise;
          wake = undefined;
        }
        if (closed) return done;
        dirty = false;
        const value = await read();
        return closed ? done : { done: false, value };
      },
      async return() {
        detach();
        return done;
      },
    };
  }
}
