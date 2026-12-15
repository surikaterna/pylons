import type { Clock } from "@pylons/contracts";

const scheduleKey = "setTimeout";

interface TimerSource<Handle> {
  readonly performance: { now(): number };
  [scheduleKey](callback: () => void, delay: number): Handle;
  clearTimeout(handle: Handle): void;
}

export function createClock<Handle>(source: TimerSource<Handle>): Clock {
  return {
    now: () => source.performance.now(),
    schedule(delay, callback) {
      const handle = source[scheduleKey](callback, delay);
      let disposed = false;
      return {
        dispose() {
          if (disposed) return;
          disposed = true;
          source.clearTimeout(handle);
        },
      };
    },
  };
}
