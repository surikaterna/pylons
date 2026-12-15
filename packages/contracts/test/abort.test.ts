import { expect, test } from "bun:test";
import { fromAbortSignal } from "../src/abort.js";
import type { Cancellation } from "../src/index.js";

test("native signals expose live state and notify late subscribers immediately", () => {
  const controller = new AbortController();
  const cancellation: Cancellation = fromAbortSignal(controller.signal);
  expect(cancellation.cancelled).toBe(false);
  const states: boolean[] = [];
  cancellation.onCancel(() => states.push(cancellation.cancelled));
  controller.abort();
  controller.abort();
  expect(states).toEqual([true]);
  const late = fromAbortSignal(controller.signal);
  late.onCancel(() => states.push(late.cancelled)).dispose();
  expect(states).toEqual([true, true]);
});

test("duplicate native subscriptions are independent and disposal is idempotent", () => {
  const controller = new AbortController();
  const { onCancel } = fromAbortSignal(controller.signal);
  let calls = 0;
  const listener = () => calls++;
  const first = onCancel(listener);
  onCancel(listener);
  onCancel(listener);
  first.dispose();
  first.dispose();
  controller.abort();
  expect(calls).toBe(2);
});

function trackedSignal() {
  const listeners = new Set<() => void>();
  return {
    aborted: false,
    listeners,
    addEventListener(type: "abort", listener: () => void) {
      expect(type).toBe("abort");
      listeners.add(listener);
    },
    removeEventListener(type: "abort", listener: () => void) {
      expect(type).toBe("abort");
      expect(listeners.delete(listener)).toBe(true);
    },
    dispatch() {
      for (const listener of [...listeners]) listener();
    },
  };
}

test("cleanup precedes reentrant callbacks and disposed snapshot entries stay inert", () => {
  const signal = trackedSignal();
  const { onCancel } = fromAbortSignal(signal);
  expect(signal.listeners.size).toBe(0);
  const calls: string[] = [];
  const first = onCancel(() => {
    calls.push("first");
    second.dispose();
    expect(signal.listeners.size).toBe(0);
    signal.dispatch();
    onCancel(() => calls.push("late"));
  });
  const second = onCancel(() => calls.push("second"));
  signal.dispatch();
  expect(calls).toEqual([]);
  signal.aborted = true;
  signal.dispatch();
  first.dispose();
  expect(calls).toEqual(["first", "late"]);
  expect(signal.listeners.size).toBe(0);
});
