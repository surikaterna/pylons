import { expect, test } from "bun:test";
import type { Result } from "@pylons/contracts";
import { createHttpDefinitionCatalog, readHttpPlan } from "../src/index.js";
import type { HttpSourceOptions, MetadataResponse, TransportFailure } from "../src/types.js";
import { Cancel, context, deferred, definition, options, parsedPlan, plan } from "./fixtures.js";

test("catalog snapshots externally verified context at construction and requested ref at read", async () => {
  const input = { ...context };
  const ref = { ...definition };
  const pending = deferred<Result<MetadataResponse, TransportFailure>>();
  const catalog = createHttpDefinitionCatalog({ ...options("http://localhost"), transport: { read: () => pending.promise } }, input);
  input.authorizationId = "other";
  const result = catalog.read(ref, new Cancel());
  ref.pluginId = "other";
  pending.resolve({ success: true, data: { status: 200, body: JSON.stringify(plan()) } });
  const expected = plan().definitions[0];
  if (!expected) throw new Error("Missing fixture");
  expect(await result).toEqual({ success: true, data: expected });
});
test("plan read snapshots verified context across policy and transport awaits", async () => {
  const input = { ...context };
  const pending = deferred<Result<MetadataResponse, TransportFailure>>();
  const settings = { ...options("http://localhost"), transport: { read: () => pending.promise } };
  const result = readHttpPlan(settings, input, new Cancel());
  input.authorizationId = "other";
  pending.resolve({ success: true, data: { status: 200, body: JSON.stringify(plan()) } });
  expect(await result).toEqual({ success: true, data: parsedPlan() });
});
test("transport uses the same immutable URL and credentials the authorizer inspected", async () => {
  const endpoint = { url: "http://localhost/metadata", headers: { authorization: "Bearer authorized" } };
  const base = options(endpoint.url);
  const permission = deferred<void>();
  const settings: HttpSourceOptions = {
    ...base,
    resolveEndpoint: () => endpoint,
    authorization: {
      async authorize(request, resolved, cancellation) {
        expect(resolved).toEqual({ url: "http://localhost/metadata", headers: { authorization: "Bearer authorized" } });
        expect(Object.isFrozen(resolved.headers)).toBe(true);
        await permission.promise;
        return base.authorization.authorize(request, resolved, cancellation);
      },
    },
    transport: {
      async read({ endpoint: resolved }) {
        expect(resolved).toEqual({ url: "http://localhost/metadata", headers: { authorization: "Bearer authorized" } });
        return { success: true, data: { status: 200, body: JSON.stringify(plan()) } };
      },
    },
  };
  const result = readHttpPlan(settings, context, new Cancel());
  endpoint.url = "http://wrong.invalid";
  endpoint.headers.authorization = "Bearer wrong";
  permission.resolve();
  expect(await result).toEqual({ success: true, data: parsedPlan() });
});
test("metadata policy denial of same authorization identity cannot fall back to cached success", async () => {
  let denied = false;
  let reads = 0;
  const base = options("http://localhost");
  const settings: HttpSourceOptions = {
    ...base,
    authorization: {
      async authorize(request, endpoint, cancellation) {
        return denied ? { success: false, error: { code: "unauthorized" } } : base.authorization.authorize(request, endpoint, cancellation);
      },
    },
    transport: {
      async read() {
        reads++;
        return { success: true, data: { status: 200, body: JSON.stringify(plan()) } };
      },
    },
  };
  expect((await readHttpPlan(settings, context, new Cancel())).success).toBe(true);
  denied = true;
  expect(await readHttpPlan(settings, context, new Cancel())).toEqual({ success: false, error: { code: "unavailable" } });
  expect(reads).toBe(1);
});
test("policy never called for pre-cancelled read and no resources acquired", async () => {
  const base = options("http://localhost");
  const cancel = new Cancel();
  cancel.cancel();
  const settings = {
    ...base,
    authorization: {
      async authorize() {
        throw new Error("must not run");
      },
    },
  };
  expect(await readHttpPlan(settings, context, cancel)).toEqual({ success: false, error: { code: "cancelled" } });
  expect(cancel.subscriptions).toBe(0);
});
test("bad option bounds fail closed without transport", async () => {
  const base = options("http://localhost");
  const invalid: readonly Partial<HttpSourceOptions>[] = [
    { maxResponseBytes: Infinity },
    { maxResponseBytes: 1.5 },
    { maxResponseBytes: 0 },
    { timeoutMilliseconds: NaN },
    { timeoutMilliseconds: Infinity },
    { timeoutMilliseconds: 0 },
  ];
  for (const override of invalid)
    expect(await readHttpPlan({ ...base, ...override }, context, new Cancel())).toEqual({ success: false, error: { code: "unavailable" } });
});
test("throwing cleanup still attempts every own release", async () => {
  const base = options("http://localhost");
  let releases = 0;
  const settings: HttpSourceOptions = {
    ...base,
    clock: {
      now: () => 1000,
      schedule: () => ({
        dispose() {
          releases++;
          throw new Error("private-clock");
        },
      }),
    },
    transport: {
      async read() {
        return { success: true, data: { status: 200, body: JSON.stringify(plan()) } };
      },
    },
  };
  expect(
    (
      await readHttpPlan(settings, context, {
        cancelled: false,
        onCancel: () => ({
          dispose() {
            releases++;
            throw new Error("private-subscription");
          },
        }),
      })
    ).success,
  ).toBe(true);
  expect(releases).toBe(2);
});
test("real HTTP latest read supersedes earlier deferred HTTP response", async () => {
  const entered = deferred<void>();
  const held = deferred<Response>();
  let reads = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() {
      if (++reads === 1) {
        entered.resolve();
        return held.promise;
      }
      return Response.json(plan(context, "a"));
    },
  });
  try {
    const settings = options(server.url.href);
    const first = readHttpPlan(settings, context, new Cancel());
    await entered.promise;
    expect(await readHttpPlan(settings, context, new Cancel())).toEqual({ success: true, data: parsedPlan(context, "a") });
    held.resolve(Response.json(plan(context, "z")));
    expect(await first).toEqual({ success: false, error: { code: "cancelled" } });
  } finally {
    held.resolve(new Response());
    server.stop(true);
  }
});
