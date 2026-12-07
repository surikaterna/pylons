import { expect, test } from "bun:test";
import type { Provider } from "@pylons/contracts";
import { capability, deferred, harness, plan, request, TestClock } from "./fixtures.js";

const success: { success: true; data: string } = { success: true, data: "original" };
const unavailable: { success: false; error: { code: "unavailable" } } = { success: false, error: { code: "unavailable" } };

class SharedProvider implements Provider {
  #calls = 0;
  invokeLookups = 0;
  readonly entered = deferred<void>();
  constructor(private readonly result: Promise<typeof success>) {}

  get calls() {
    return this.#calls;
  }

  get invoke(): Provider["invoke"] {
    this.invokeLookups++;
    return async function (this: SharedProvider) {
      this.#calls++;
      this.entered.resolve();
      return this.result;
    };
  }
}

class HostPort {
  readonly tuple = { ...capability };
  capabilityLookups = 0;
  providerLookups = 0;
  readyLookups = 0;

  constructor(
    private readonly shared: Provider,
    private readonly readReady: () => boolean,
    private readonly onProviderLookup: () => void = () => {},
  ) {}

  get capability() {
    this.capabilityLookups++;
    return this.tuple;
  }

  get provider() {
    this.providerLookups++;
    this.onProviderLookup();
    return this.shared;
  }

  get isReady() {
    this.readyLookups++;
    return function (this: HostPort) {
      return this.readReady();
    };
  }
}

test.each(["entry", "result"])("host routing accessors do not run at %s, even for A and B sharing a provider", async (stage) => {
  const completion = deferred<typeof success>();
  const provider = new SharedProvider(stage === "entry" ? Promise.resolve(success) : completion.promise);
  let armed = false;
  let readyPort = "A";
  const a = new HostPort(
    provider,
    () => readyPort === "A",
    () => {
      if (armed) readyPort = "B";
    },
  );
  const b = new HostPort(provider, () => readyPort === "B");
  const clock = new (class extends TestClock {
    override schedule(delay: number, callback: () => void) {
      if (stage === "entry") armed = true;
      return super.schedule(delay, callback);
    }
  })();
  const { runtime } = harness(plan([]), {}, { hostCapabilities: [a, b], clock });
  const registrationLookups = [a.providerLookups, b.providerLookups, provider.invokeLookups];
  expect((await runtime.apply(plan([]))).success).toBe(true);
  const pending = runtime.invoke(capability, null, request());
  if (stage === "result") {
    await provider.entered.promise;
    armed = true;
    completion.resolve(success);
  }
  expect(await pending).toEqual(success);
  expect(readyPort).toBe("A");
  expect(registrationLookups).toEqual([1, 1, 2]);
  for (const port of [a, b]) {
    expect([port.capabilityLookups, port.providerLookups, port.readyLookups]).toEqual([1, 1, 1]);
  }
  expect(provider.invokeLookups).toBe(2);
  expect(provider.calls).toBe(1);
  expect(clock.pending).toBe(0);
  await runtime.shutdown();
});

test("registered tuples are copied without freezing host state", async () => {
  const provider = new SharedProvider(Promise.resolve(success));
  const port = new HostPort(provider, () => true);
  const { runtime } = harness(plan([]), {}, { hostCapabilities: [port] });
  Object.assign(port.tuple, { capabilityId: "alternate", contractVersion: "v2" });
  expect(Object.isFrozen(port)).toBe(false);
  expect(Object.isFrozen(provider)).toBe(false);
  expect((await runtime.apply(plan([]))).success).toBe(true);
  expect(await runtime.invoke(port.tuple, null, request())).toEqual(unavailable);
  expect(await runtime.invoke(capability, null, request())).toEqual(success);
  await runtime.shutdown();
});

test.each(["initial", "entry", "result"])("explicit revoke in a readiness callback still fences %s", async (stage) => {
  const completion = deferred<typeof success>();
  const provider = new SharedProvider(stage === "result" ? completion.promise : Promise.resolve(success));
  let armed = false;
  let revoking: Promise<unknown> | undefined;
  const clock = new (class extends TestClock {
    override schedule(delay: number, callback: () => void) {
      if (stage === "entry") armed = true;
      return super.schedule(delay, callback);
    }
  })();
  // Deliberate reentry fault injection, not a supported way to change readiness.
  const port = new HostPort(provider, () => {
    if (armed) revoking = runtime.revoke();
    return true;
  });
  const { runtime } = harness(plan([]), {}, { hostCapabilities: [port], clock });
  expect((await runtime.apply(plan([]))).success).toBe(true);
  expect(armed).toBe(false);
  if (stage === "initial") armed = true;
  const pending = runtime.invoke(capability, null, request());
  if (stage === "result") {
    await provider.entered.promise;
    armed = true;
    completion.resolve(success);
  }
  expect(await pending).toEqual(stage === "initial" ? { success: false, error: { code: "cancelled" } } : unavailable);
  expect(revoking).toBeDefined();
  await revoking;
  expect(provider.calls).toBe(stage === "result" ? 1 : 0);
  expect(clock.pending).toBe(0);
  await runtime.shutdown();
});
