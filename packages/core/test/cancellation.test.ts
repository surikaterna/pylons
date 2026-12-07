import { expect, test } from "bun:test";
import type { Cancellation } from "@pylons/contracts";
import { ActivationFlight } from "../src/activationflight.js";
import { CancellationSource } from "../src/cancellation.js";
import { flush } from "./fixtures.js";
import { TrackedSignal } from "./invocation-cancellation-fixtures.js";

function throwOnDispose(): never {
  throw new Error("host unsubscribe failed");
}

test("disposing a linked source releases remaining parents and closes the emitter", () => {
  const first = new TrackedSignal(throwOnDispose);
  const second = new TrackedSignal();
  const source = new CancellationSource([first, second]);
  let fired = false;
  source.onCancel(() => {
    fired = true;
  });
  expect(() => source.dispose()).not.toThrow();
  expect(first.subscriptions + second.subscriptions).toBe(0);
  second.cancel();
  expect(source.cancelled).toBe(false);
  source.cancel();
  expect(fired).toBe(false);
});

test("inline parent cancellation releases a late-returned throwing unsubscribe", () => {
  const prior = new TrackedSignal();
  const inline: Cancellation = {
    cancelled: false,
    onCancel(listener) {
      listener();
      return { dispose: throwOnDispose };
    },
  };
  const source = new CancellationSource([prior, inline]);
  expect(source.cancelled).toBe(true);
  expect(prior.subscriptions).toBe(0);
});

test("a failed parent registration rolls back already acquired links", () => {
  const prior = new TrackedSignal(throwOnDispose);
  const broken: Cancellation = {
    cancelled: false,
    onCancel() {
      throw new Error("host registration failed");
    },
  };
  expect(() => new CancellationSource([prior, broken])).toThrow("host registration failed");
  expect(prior.subscriptions).toBe(0);
});

test("activation join settles after throwing unsubscribe on successful work", async () => {
  const caller = new TrackedSignal(throwOnDispose);
  const outcome = { success: true, data: undefined } satisfies Awaited<ReturnType<ActivationFlight["join"]>>;
  const flight = new ActivationFlight(
    async () => outcome,
    () => {},
  );
  expect(await Promise.race([flight.join(caller), flush()])).toEqual(outcome);
  expect(caller.subscriptions).toBe(0);
});

test("cancelled activation join releases the last lease even when unsubscribe throws", async () => {
  const caller = new TrackedSignal(throwOnDispose);
  let abandoned = 0;
  const flight = new ActivationFlight(
    () => new Promise(() => {}),
    () => abandoned++,
  );
  const pending = flight.join(caller);
  expect(() => caller.cancel()).not.toThrow();
  expect(await Promise.race([pending, flush()])).toEqual({ success: false, error: { code: "cancelled" } });
  expect(flight.cancellation.cancelled).toBe(true);
  expect(abandoned).toBe(1);
  expect(caller.subscriptions).toBe(0);
});

test("inline activation cancellation also releases its late-returned unsubscribe once", async () => {
  let releases = 0;
  const caller: Cancellation = {
    cancelled: false,
    onCancel(listener) {
      listener();
      return {
        dispose() {
          releases++;
          listener();
          throwOnDispose();
        },
      };
    },
  };
  const flight = new ActivationFlight(
    () => new Promise(() => {}),
    () => {},
  );
  expect(await flight.join(caller)).toEqual({ success: false, error: { code: "cancelled" } });
  expect(flight.cancellation.cancelled).toBe(true);
  expect(releases).toBe(1);
});
