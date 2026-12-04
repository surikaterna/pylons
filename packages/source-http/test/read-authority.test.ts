import { expect, spyOn, test } from "bun:test";
import { parseResolvedPlan } from "@pylons/contracts";
import { createHttpDefinitionCatalog, createHttpPlanSource } from "../src/index.js";
import type { HttpSourceOptions, MetadataGrant, TransportFailure } from "../src/types.js";
import { Cancel, context, deferred, definition, options, plan, TestClock } from "./fixtures.js";

const grant = { sourceId: "fixture", authorizedUntil: 1300, maxFreshnessMilliseconds: 300 };
const success = { success: true, data: { status: 200, body: JSON.stringify(plan()) } } as const;
const unavailable = { success: false, error: { code: "unavailable" } } as const;
const cancelled = { success: false, error: { code: "cancelled" } } as const;
const kinds = ["plan", "definition"] as const;
const limits = [
  [1200, 500],
  [1500, 200],
] as const;

function read(kind: (typeof kinds)[number], settings: HttpSourceOptions, cancellation = new Cancel(), bound = context) {
  return kind === "plan"
    ? createHttpPlanSource(settings).read(bound, cancellation)
    : createHttpDefinitionCatalog(settings, bound).read(definition, cancellation);
}

function expectedDefinition() {
  const [expected] = plan().definitions;
  if (!expected) throw new Error("Missing fixture definition");
  return expected;
}

function timedSettings(clock: TestClock, authorizedUntil: number, maxFreshnessMilliseconds: number): HttpSourceOptions {
  return {
    ...options("http://fixture.invalid", clock),
    authorization: { authorize: async () => ({ success: true, data: { ...grant, authorizedUntil, maxFreshnessMilliseconds } }) },
    transport: {
      async read() {
        clock.time = 1199;
        return success;
      },
    },
  };
}

for (const kind of kinds) {
  test(`${kind}: transport errors map only known codes and never imply authority revocation`, async () => {
    for (const code of ["oversize", "cancelled", "unavailable", "unauthorized", "synthetic-foreign-code", undefined]) {
      const error: TransportFailure = { code: "unavailable" };
      if (code === undefined) Reflect.deleteProperty(error, "code");
      else Reflect.set(error, "code", code);
      const result = await read(kind, {
        ...options("http://fixture.invalid"),
        transport: { read: async () => ({ success: false, error }) },
      });
      if (code === "oversize") {
        if (kind === "plan") expect(result).toEqual({ success: false, error: { code: "invalid-plan" } });
        else expect(result).toEqual({ success: false, error: { code: "invalid-definition" } });
      } else {
        expect(result).toEqual(code === "cancelled" ? cancelled : unavailable);
      }
    }
  });

  test(`${kind}: both exclusive deadlines and elapsed rollback are checked after watchdog disposal`, async () => {
    for (const [authorizedUntil, maxFreshnessMilliseconds] of limits) {
      for (const finish of [1198, 1199, 1200, 1201]) {
        const clock = new TestClock();
        const schedule = clock.schedule.bind(clock);
        clock.schedule = (delay, callback) => {
          const watchdog = schedule(delay, callback);
          return {
            dispose() {
              watchdog.dispose();
              clock.time = finish;
            },
          };
        };
        const caller = new Cancel();
        const result = await read(kind, timedSettings(clock, authorizedUntil, maxFreshnessMilliseconds), caller);
        if (finish !== 1199) expect(result).toEqual(unavailable);
        else if (kind === "plan") expect(result).toEqual({ success: true, data: plan() });
        else expect(result).toEqual({ success: true, data: expectedDefinition() });
        expect(clock.timers.size).toBe(0);
        expect(caller.subscriptions).toBe(0);
      }
    }
  });

  test(`${kind}: cancellation during finalization takes precedence over expired success`, async () => {
    for (const stage of ["dispose", "final-clock"]) {
      const clock = new TestClock();
      const caller = new Cancel();
      const stop = () => {
        clock.time = 1300;
        caller.cancel();
      };
      let disposed = false;
      clock.schedule = () => ({
        dispose() {
          disposed = true;
          if (stage === "dispose") stop();
        },
      });
      clock.now = () => {
        if (disposed && stage === "final-clock") stop();
        return clock.time;
      };
      expect(await read(kind, timedSettings(clock, grant.authorizedUntil, grant.maxFreshnessMilliseconds), caller)).toEqual(cancelled);
      expect(caller.subscriptions).toBe(0);
    }
  });

  test(`${kind}: a reentrant read during cleanup supersedes the earlier candidate`, async () => {
    const clock = new TestClock();
    let first = true;
    const later = deferred<boolean>();
    clock.schedule = () => ({
      dispose() {
        if (!first) return;
        first = false;
        void start().then((result) => later.resolve(result.success));
      },
    });
    const settings = { ...options("http://fixture.invalid", clock), transport: { read: async () => success } };
    const source = createHttpPlanSource(settings);
    const catalog = createHttpDefinitionCatalog(settings, context);
    const start = () => (kind === "plan" ? source.read(context, new Cancel()) : catalog.read(definition, new Cancel()));
    const earlier = await start();
    expect(await later.promise).toBe(true);
    expect(earlier).toEqual(cancelled);
  });

  test(`${kind}: only canonical grant identities can send inert credentials`, async () => {
    const requests: (string | null)[] = [];
    let response = plan();
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        requests.push(request.headers.get("authorization"));
        return Response.json(response);
      },
    });
    const base = options(server.url.href);
    const inertCredential = "Bearer synthetic-test-fixture";
    let reads = 0;
    try {
      for (const [sourceId, valid] of [
        ["invalid source", false],
        ["-prefix", false],
        ["a".repeat(257), false],
        [`A._-${"a".repeat(252)}`, true],
      ] as const) {
        response = { ...plan(), provenance: { ...plan().provenance, sourceId } };
        expect(parseResolvedPlan(response).success).toBe(valid);
        const result = await read(kind, {
          ...base,
          resolveEndpoint: () => ({ url: server.url.href, headers: { authorization: inertCredential } }),
          authorization: { authorize: async () => ({ success: true, data: { ...grant, sourceId } }) },
          transport: {
            read(request) {
              reads++;
              return base.transport.read(request);
            },
          },
        });
        if (valid) expect(result.success).toBe(true);
        else expect(result).toEqual(unavailable);
        expect(reads).toBe(Number(valid));
        expect(requests).toEqual(valid ? [inertCredential] : []);
      }
    } finally {
      server.stop(true);
    }
  });

  test(`${kind}: noncanonical context is rejected before resolving credentials`, async () => {
    let resolved = 0;
    const result = await read(
      kind,
      {
        ...options("http://fixture.invalid"),
        resolveEndpoint() {
          resolved++;
          throw new Error("unusable context");
        },
      },
      new Cancel(),
      { authorizationId: "invalid context" },
    );
    expect(result).toEqual(unavailable);
    expect(resolved).toBe(0);
  });

  test(`${kind}: deadline starts before policy, and either limit can block transport`, async () => {
    for (const grant of [
      { sourceId: "fixture", authorizedUntil: 1500, maxFreshnessMilliseconds: 200 },
      { sourceId: "fixture", authorizedUntil: 1200, maxFreshnessMilliseconds: 500 },
    ]) {
      const clock = new TestClock();
      const permission = deferred<{ success: true; data: MetadataGrant }>();
      let reads = 0;
      const result = read(kind, {
        ...options("http://localhost", clock),
        authorization: { authorize: () => permission.promise },
        transport: {
          async read() {
            reads++;
            return success;
          },
        },
      });
      clock.time = 1200;
      permission.resolve({ success: true, data: grant });
      expect(await result).toEqual(unavailable);
      expect(reads).toBe(0);
      expect(clock.timers.size).toBe(0);
    }
  });

  test(`${kind}: each exclusive deadline is enforced across transport without a grant timer`, async () => {
    for (const [authorizedUntil, maxFreshnessMilliseconds] of limits) {
      for (const finish of [1199, 1200, 1201]) {
        const clock = new TestClock();
        const entered = deferred<void>();
        const wire = deferred<typeof success>();
        const result = read(kind, {
          ...options("http://localhost", clock),
          authorization: {
            async authorize() {
              clock.time = 1100;
              return { success: true, data: { ...grant, authorizedUntil, maxFreshnessMilliseconds } };
            },
          },
          transport: {
            read() {
              entered.resolve();
              return wire.promise;
            },
          },
        });
        await entered.promise;
        expect(clock.timers.size).toBe(1);
        clock.time = finish;
        wire.resolve(success);
        const outcome = await result;
        if (finish >= 1200) expect(outcome).toEqual(unavailable);
        else if (kind === "plan") expect(outcome).toEqual({ success: true, data: plan() });
        else expect(outcome).toEqual({ success: true, data: expectedDefinition() });
        expect(clock.timers.size).toBe(0);
      }
    }
  });

  test(`${kind}: nonfinite and decreasing clock samples fail closed at each stage`, async () => {
    for (const times of [
      [NaN, 1100, 1200],
      [Infinity, 1100, 1200],
      [1000, NaN, 1200],
      [1000, 999, 1200],
      [1000, 1100, Infinity],
      [1000, 1100, 1050],
    ] as const) {
      const [start, beforeTransport] = times;
      const clock = new TestClock();
      const samples = [...times];
      clock.now = () => samples.shift() ?? NaN;
      let policies = 0;
      let reads = 0;
      expect(
        await read(kind, {
          ...options("http://localhost", clock),
          authorization: {
            async authorize() {
              policies++;
              return { success: true, data: grant };
            },
          },
          transport: {
            async read() {
              reads++;
              return success;
            },
          },
        }),
      ).toEqual(unavailable);
      expect(policies).toBe(Number(Number.isFinite(start)));
      expect(reads).toBe(Number(Number.isFinite(start) && Number.isFinite(beforeTransport) && beforeTransport >= start));
    }
  });
}

test("catalog: samples the grant clock after exact definition selection", async () => {
  for (const [authorizedUntil, maxFreshnessMilliseconds] of limits) {
    const clock = new TestClock();
    const original = Array.prototype.find;
    let selected = false;
    let restore: (() => void) | undefined;
    // Install only after parsing; the selected definition is a frozen Contracts value.
    clock.schedule = () => ({
      dispose() {
        const hook = spyOn(Array.prototype, "find").mockImplementation(function (
          this: unknown[],
          predicate: (value: unknown, index: number, array: unknown[]) => unknown,
          thisArg?: unknown,
        ) {
          const match: unknown = original.call(this, predicate, thisArg);
          if (Object.isFrozen(this) && this.length === 1 && match && Object.isFrozen(match)) {
            hook.mockRestore();
            selected = true;
            clock.time = 1200;
          }
          return match;
        });
        restore = () => hook.mockRestore();
      },
    });
    try {
      const result = await read("definition", timedSettings(clock, authorizedUntil, maxFreshnessMilliseconds));
      expect(selected).toBe(true);
      expect(result).toEqual(unavailable);
    } finally {
      if (!selected) restore?.();
    }
  }
});

test("incomplete or unusable metadata grants never reach transport", async () => {
  const missingSource = { ...grant };
  Reflect.deleteProperty(missingSource, "sourceId");
  const nonStringSource = Object.defineProperty({ ...grant }, "sourceId", { value: 123 });
  const badGrants = [
    missingSource,
    nonStringSource,
    { ...grant, sourceId: "" },
    ...[NaN, Infinity, 1000].map((authorizedUntil) => ({ ...grant, authorizedUntil })),
    ...[NaN, Infinity, 0, -1].map((maxFreshnessMilliseconds) => ({ ...grant, maxFreshnessMilliseconds })),
  ];
  for (const data of badGrants) {
    let reads = 0;
    expect(
      await read("plan", {
        ...options("http://localhost"),
        authorization: { authorize: async () => ({ success: true, data }) },
        transport: {
          async read() {
            reads++;
            return success;
          },
        },
      }),
    ).toEqual(unavailable);
    expect(reads).toBe(0);
  }
});

test("an overflowing start-time horizon is rejected even with a finite absolute grant", async () => {
  const clock = new TestClock();
  clock.time = Number.MAX_VALUE / 2;
  expect(
    await read("plan", {
      ...options("http://localhost", clock),
      authorization: {
        authorize: async () => ({
          success: true,
          data: { ...grant, authorizedUntil: Number.MAX_VALUE, maxFreshnessMilliseconds: Number.MAX_VALUE },
        }),
      },
      transport: { read: async () => success },
    }),
  ).toEqual(unavailable);
});

test("mutation of the policy's grant while transport is pending cannot change source binding or deadline", async () => {
  const data = { ...grant };
  const clock = new TestClock();
  const entered = deferred<void>();
  const wire = deferred<typeof success>();
  const result = read("definition", {
    ...options("http://localhost", clock),
    authorization: { authorize: async () => ({ success: true, data }) },
    transport: {
      read() {
        entered.resolve();
        return wire.promise;
      },
    },
  });
  await entered.promise;
  data.sourceId = "other";
  data.authorizedUntil = 1001;
  clock.time = 1299;
  wire.resolve(success);
  expect(await result).toEqual({ success: true, data: expectedDefinition() });
});
