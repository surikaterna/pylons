import { expect, test } from "bun:test";
import type { Result } from "@pylons/contracts";
import { createHttpDefinitionCatalog, readHttpPlan } from "../src/index.js";
import type { MetadataResponse, TransportFailure } from "../src/types.js";
import { Cancel, context, deferred, definition, options, parsedPlan, plan, TestClock } from "./fixtures.js";

type ResponseResult = Result<MetadataResponse, TransportFailure>;
function successful(revision = "z"): ResponseResult {
  return { success: true, data: { status: 200, body: JSON.stringify(plan(context, revision)) } };
}
test("latest local request wins despite opaque revision order and uncooperative late transport", async () => {
  const first = deferred<ResponseResult>();
  let reads = 0;
  const clock = new TestClock();
  const settings = {
    ...options("http://localhost", clock),
    transport: { read: async () => (++reads === 1 ? first.promise : successful("a")) },
  };
  const oldCancel = new Cancel();
  const old = readHttpPlan(settings, context, oldCancel);
  await Promise.resolve();
  const latest = await readHttpPlan(settings, context, new Cancel());
  expect(latest).toEqual({ success: true, data: parsedPlan(context, "a") });
  expect(await old).toEqual({ success: false, error: { code: "cancelled" } });
  first.resolve(successful("z"));
  await Promise.resolve();
  expect(clock.timers.size).toBe(0);
  expect(oldCancel.subscriptions).toBe(0);
});
test("latest cancelled read cannot revive older read", async () => {
  const pending = deferred<ResponseResult>();
  const settings = { ...options("http://localhost"), transport: { read: () => pending.promise } };
  const first = readHttpPlan(settings, context, new Cancel());
  const cancel = new Cancel();
  const second = readHttpPlan(settings, context, cancel);
  cancel.cancel();
  pending.resolve(successful());
  expect(await first).toEqual({ success: false, error: { code: "cancelled" } });
  expect(await second).toEqual({ success: false, error: { code: "cancelled" } });
});
test("superseded cleanup cannot delete the replacement's ownership", async () => {
  const pending = deferred<ResponseResult>();
  const clock = new TestClock();
  const settings = { ...options("http://localhost", clock), transport: { read: () => pending.promise } };
  const first = readHttpPlan(settings, context, new Cancel());
  const replacement = readHttpPlan(settings, context, new Cancel());
  expect(await first).toEqual({ success: false, error: { code: "cancelled" } });
  expect(clock.timers.size).toBe(1);
  pending.resolve(successful("replacement"));
  expect(await replacement).toEqual({ success: true, data: parsedPlan(context, "replacement") });
  expect(clock.timers.size).toBe(0);
});
test("identical option values, plan/catalog reads, and separately bound catalogs keep independent ownership", async () => {
  const pending = deferred<ResponseResult>();
  const settings = { ...options("http://localhost"), transport: { read: () => pending.promise } };
  const firstCatalog = createHttpDefinitionCatalog(settings, context);
  const secondCatalog = createHttpDefinitionCatalog(settings, context);
  const reads = [
    readHttpPlan(settings, context, new Cancel()),
    readHttpPlan({ ...settings }, context, new Cancel()),
    firstCatalog.read(definition, new Cancel()),
    secondCatalog.read(definition, new Cancel()),
  ];
  pending.resolve(successful());
  const expectedPlan = parsedPlan();
  const [expectedDefinition] = expectedPlan.definitions;
  if (!expectedDefinition) throw new Error("Missing fixture definition");
  expect(await Promise.all(reads)).toEqual([
    { success: true, data: expectedPlan },
    { success: true, data: expectedPlan },
    { success: true, data: expectedDefinition },
    { success: true, data: expectedDefinition },
  ]);
});
test("timeout releases own resources even when foreign transport never settles", async () => {
  const clock = new TestClock();
  const cancel = new Cancel();
  const settings = options("http://localhost", clock);
  const result = readHttpPlan({ ...settings, transport: { read: () => new Promise(() => undefined) } }, context, cancel);
  clock.expire();
  expect(await result).toEqual({ success: false, error: { code: "cancelled" } });
  expect(clock.timers.size).toBe(0);
  expect(cancel.subscriptions).toBe(0);
});
test("read failure or an expired metadata grant cannot reuse an earlier success", async () => {
  const clock = new TestClock();
  let reads = 0;
  const settings = {
    ...options("http://localhost", clock),
    transport: {
      async read(): Promise<ResponseResult> {
        return ++reads === 2 ? { success: false, error: { code: "unavailable" } } : successful();
      },
    },
  };
  expect((await readHttpPlan(settings, context, new Cancel())).success).toBe(true);
  expect(await readHttpPlan(settings, context, new Cancel())).toEqual({ success: false, error: { code: "unavailable" } });
  clock.time = 2000;
  expect(await readHttpPlan(settings, context, new Cancel())).toEqual({ success: false, error: { code: "unavailable" } });
  expect(reads).toBe(2);
});
test("all foreign boundary throws are redacted typed failures", async () => {
  const secret = new Error("https://private/?credential=config document stack");
  const base = options("http://localhost");
  const overrides = [
    {
      resolveEndpoint: () => {
        throw secret;
      },
    },
    {
      authorization: {
        authorize: async () => {
          throw secret;
        },
      },
    },
    {
      transport: {
        read: async () => {
          throw secret;
        },
      },
    },
    {
      clock: {
        now: () => {
          throw secret;
        },
        schedule: () => {
          throw secret;
        },
      },
    },
  ];
  for (const override of overrides) {
    expect(await readHttpPlan({ ...base, ...override }, context, new Cancel())).toEqual({ success: false, error: { code: "unavailable" } });
  }
});
test("injected oversize string is rejected too, with UTF8 byte accounting", async () => {
  const base = options("http://localhost");
  expect(
    await readHttpPlan(
      {
        ...base,
        maxResponseBytes: 10,
        transport: {
          async read() {
            return { success: true, data: { status: 200, body: "😀😀😀" } };
          },
        },
      },
      context,
      new Cancel(),
    ),
  ).toEqual({ success: false, error: { code: "invalid-plan" } });
});
