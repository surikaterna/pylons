import type { Clock } from "@pylons/contracts";

const scheduleKey = "setTimeout";

export function validTimerDelay(ms: number): boolean {
  return Number.isInteger(ms) && ms >= 1 && ms <= 2_147_483_647;
}

interface TimerSource<Handle> {
  readonly performance: { now(): number };
  [scheduleKey](callback: () => void, delay: number): Handle;
  clearTimeout(handle: Handle): void;
}

export function createClock<Handle>(source: TimerSource<Handle>): Clock {
  return {
    now: () => source.performance.now(),
    schedule(delay, callback) {
      if (!validTimerDelay(delay)) throw new RangeError("Expected whole milliseconds in 1..2147483647");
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
