import { expect, test } from "bun:test";
import type { Provider } from "@pylons/contracts";
import { createHostRuntime, type HostRuntime, invokeHostMethod } from "../src/host.js";
import { capability, deferred, TestClock } from "./fixtures.js";
import { TrackedSignal } from "./invocation-cancellation-fixtures.js";

type Outcome = Awaited<ReturnType<HostRuntime["invoke"]>>;
const unavailable: Outcome = { success: false, error: { code: "unavailable" } };
const timeout: Outcome = { success: false, error: { code: "provider-failed", reason: "timeout" } };

function fixture() {
  const lifetime = new TrackedSignal();
  const clock = new TestClock();
  const host: "browser" = "browser";
  return { capability, host, authorizationId: "probe", clock, lifetime, invocationMs: 40, cleanupMs: 500, authorized: () => true, isReady: () => true };
}

for (const stage of ["registration", "active"]) {
  for (const first of ["close", "timer"]) {
    test.each(["abort", "dispose", "one-shot"])(`${stage}: ${first} wins across nested cleanup scheduling for %s`, async (mode) => {
      const options = fixture();
      const { clock, lifetime } = options;
      const schedule = clock.schedule.bind(clock);
      let host: HostRuntime | undefined;
      let nested: Promise<unknown> | undefined;
      let entries = 0;
      let deadlines = 0;
      let fire = () => {};
      function race() {
        if (first === "timer") fire();
        if (mode === "dispose") void host?.dispose();
        else lifetime.cancel();
      }
      clock.schedule = (ms, callback) => {
        const handle = schedule(ms, callback);
        if (ms === options.invocationMs) {
          fire = callback;
          if (stage === "registration") race();
        } else {
          deadlines++;
          nested = host?.dispose();
          fire();
        }
        return handle;
      };
      function method(): Promise<never> {
        entries++;
        if (stage === "active") race();
        return new Promise(() => {});
      }
      if (mode !== "one-shot") host = createHostRuntime({ ...options, provider: { invoke: method } });
      const { result, cleanup } = host ? { result: await host.invoke(null), cleanup: await host.dispose() } : await invokeHostMethod({ ...options, method });
      expect(result).toStrictEqual(first === "timer" ? timeout : unavailable);
      expect(cleanup.success).toBe(true);
      expect(nested).toBe(host?.dispose());
      expect(entries).toBe(Number(stage === "active"));
      expect(deadlines).toBe(1);
      expect(clock.pending).toBe(0);
      expect(lifetime.subscriptions).toBe(0);
    });
  }
}

for (const first of ["close", "timer"]) {
  test.each(["abort", "dispose"])(`concurrent calls: ${first} wins when cancellation fires a sibling watchdog during %s`, async (mode) => {
    const options = fixture();
    const { clock, lifetime } = options;
    const entered = deferred<void>();
    let entries = 0;
    let cancellations = 0;
    let nested: Promise<unknown> | undefined;
    const provider: Provider = {
      invoke(_, context) {
        context.cancellation.onCancel(() => {
          cancellations++;
          if (mode === "abort") lifetime.cancel();
          nested = host.dispose();
          clock.advance(options.invocationMs);
        });
        if (++entries === 2) entered.resolve();
        return new Promise(() => {});
      },
    };
    const host = createHostRuntime({ ...options, provider });
    const pending = Promise.all([host.invoke(1), host.invoke(2)]);
    await entered.promise;
    if (first === "timer") clock.advance(options.invocationMs);
    if (mode === "abort") lifetime.cancel();
    else void host.dispose();
    expect(await pending).toStrictEqual([first === "timer" ? timeout : unavailable, unavailable]);
    expect(nested).toBe(host.dispose());
    expect(cancellations).toBe(2);
    expect((await host.dispose()).success).toBe(true);
    expect(clock.pending).toBe(0);
    expect(lifetime.subscriptions).toBe(0);
  });
}
