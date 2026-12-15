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

test("native suppression cannot block independent subscriptions across adapters", () => {
  const controller = new AbortController();
  controller.signal.addEventListener("abort", (event) => event.stopImmediatePropagation());
  const { onCancel } = fromAbortSignal(controller.signal);
  let calls = 0;
  const listener = () => calls++;
  const first = onCancel(listener);
  fromAbortSignal(controller.signal).onCancel(listener);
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

test.each(["silent", "before", "after"])("abort during registration (%s) releases the installed listener before notification", (mode) => {
  const signal = trackedSignal();
  const install = signal.addEventListener;
  signal.addEventListener = (type, listener) => {
    signal.aborted = true;
    if (mode === "before") listener();
    install(type, listener);
    if (mode === "after") listener();
  };
  const sizes: number[] = [];
  const subscription = fromAbortSignal(signal).onCancel(() => sizes.push(signal.listeners.size));
  signal.dispatch();
  subscription.dispose();
  expect(sizes).toEqual([0]);
  expect(signal.listeners.size).toBe(0);
});

test("a throwing registration cannot retain a partially installed listener", () => {
  const signal = trackedSignal();
  signal.addEventListener = (_, listener) => {
    signal.listeners.add(listener);
    throw new Error("registration");
  };
  expect(() => fromAbortSignal(signal).onCancel(() => {})).toThrow("registration");
  expect(signal.listeners.size).toBe(0);
});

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
