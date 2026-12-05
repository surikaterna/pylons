import { afterAll, beforeAll, expect, test } from "bun:test";
import type { ResolvedPlan, SourceFailure } from "@pylons/contracts";
import { createHttpDefinitionCatalog, createHttpPlanSource } from "../src/index.js";
import { Cancel, context, definition, options, plan, TestClock } from "./fixtures.js";

let server: ReturnType<typeof Bun.serve>;
let origin = "";
const requests: string[] = [];
let redirected = 0;
const legacyScope = { hostId: "legacy-host", tenantId: "legacy-tenant" };
const validity = { freshUntil: 1500, authorizedUntil: 1500 };
const routingCases: Record<string, (value: ResolvedPlan) => unknown> = {
  v1: (value) => ({
    ...value,
    schemaVersion: 1,
    inventory: { ...value.inventory, schemaVersion: 1, scope: legacyScope },
    configs: value.configs.map((config) => ({ ...config, schemaVersion: 1, scope: legacyScope })),
  }),
  v2: (value) => ({ ...value, schemaVersion: 2, inventory: { ...value.inventory, schemaVersion: 2, validity } }),
  "mixed-inventory": (value) => ({ ...value, inventory: { ...value.inventory, schemaVersion: 2 } }),
  "mixed-config": (value) => ({ ...value, configs: value.configs.map((config) => ({ ...config, schemaVersion: 3 })) }),
  "mixed-definition": (value) => ({ ...value, definitions: value.definitions.map((entry) => ({ ...entry, schemaVersion: 3 })) }),
  "legacy-validity": (value) => ({ ...value, inventory: { ...value.inventory, validity } }),
  "legacy-plan-deadline": (value) => ({ ...value, authorizedUntil: 2000 }),
  "legacy-config-deadline": (value) => ({ ...value, configs: value.configs.map((config) => ({ ...config, freshUntil: 2000 })) }),
  "extra-plan": (value) => ({ ...value, scope: legacyScope }),
  "extra-inventory": (value) => ({ ...value, inventory: { ...value.inventory, hostId: legacyScope.hostId } }),
  "extra-config": (value) => ({ ...value, configs: value.configs.map((config) => ({ ...config, tenantId: legacyScope.tenantId })) }),
};
const mutations: Record<string, (value: ResolvedPlan) => unknown> = {
  scope: (value) => ({ ...value, inventory: { ...value.inventory, scope: { hostId: "host", tenantId: "other" } } }),
  revision: (value) => ({ ...value, provenance: { ...value.provenance, revision: "other" } }),
  config: (value) => ({ ...value, configs: value.configs.map((config) => ({ ...config, revision: "other" })) }),
  configScope: (value) => ({ ...value, configs: value.configs.map((config) => ({ ...config, scope: { hostId: "other", tenantId: "other" } })) }),
  legacy: (value) => ({ ...value, schemaVersion: 1 }),
  mixed: (value) => ({ ...value, configs: value.configs.map((config) => ({ ...config, schemaVersion: 1 })) }),
  wrongRef: (value) => ({ ...value, definitions: value.definitions.map((entry) => ({ ...entry, identity: { ...entry.identity, pluginId: "other" } })) }),
  auth: (value) => ({ ...value, provenance: { ...value.provenance, authorizationId: "other" } }),
  source: (value) => ({ ...value, provenance: { ...value.provenance, sourceId: "other" } }),
};
function response(request: Request): Response {
  const path = new URL(request.url).pathname.slice(1);
  requests.push(path);
  if (path === "target") redirected++;
  if (path === "redirect") return new Response(null, { status: 302, headers: { location: `${origin}/target` } });
  if (/^status-/.test(path)) return new Response("private URL/document/credential", { status: Number(path.slice(7)) });
  if (path === "bad-json") return new Response("{secret");
  if (path === "declared") return new Response("small", { headers: { "content-length": "10000" } });
  if (path === "oversize") return streamed(10000);
  if (path === "utf8") return new Response(new Uint8Array([0xff]));
  const value = plan({ authorizationId: request.headers.get("x-authorization") ?? "grant-a" });
  const [kind, routingCase] = path.split("/");
  if ((kind === "plan" || kind === "definition") && routingCase) {
    const mutate = routingCases[routingCase];
    return mutate ? Response.json(mutate(value)) : new Response(null, { status: 404 });
  }
  return Response.json(mutations[path]?.(value) ?? value);
}
function streamed(bytes: number): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    }),
  );
}
beforeAll(() => {
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: response });
  origin = server.url.origin;
});
afterAll(() => server.stop(true));

test("real HTTP plan and catalog parse canonical metadata without code requests", async () => {
  const cancel = new Cancel();
  const clock = new TestClock();
  const base = options(origin, clock);
  const settings = {
    ...base,
    resolveEndpoint: (request: Parameters<typeof base.resolveEndpoint>[0]) => ({
      ...base.resolveEndpoint(request),
      url: `${origin}/${request.kind}`,
    }),
  };
  const before = requests.length;
  const result = await createHttpPlanSource(settings).read(context, cancel);
  expect(result).toEqual({ success: true, data: plan() });
  if (!result.success || !result.data.configs[0]) throw new Error("Missing parsed plan");
  expect(Object.isFrozen(result.data.configs[0].values)).toBe(true);
  expect(Object.isFrozen(result.data.inventory)).toBe(true);
  expect(result.data.inventory).not.toHaveProperty("validity");
  const expected = plan().definitions[0];
  if (!expected) throw new Error("Fixture definition missing");
  expect(await createHttpDefinitionCatalog(settings, context).read(definition, cancel)).toEqual({ success: true, data: expected });
  expect(clock.timers.size).toBe(0);
  expect(cancel.subscriptions).toBe(0);
  expect(requests.slice(before)).toEqual(["plan", "definition"]);
});
const statusCases: readonly (readonly [number, SourceFailure["code"]])[] = [
  [401, "unavailable"],
  [403, "unavailable"],
  [404, "unavailable"],
  [500, "unavailable"],
  [204, "unavailable"],
];
for (const [status, code] of statusCases) {
  test(`real HTTP status ${status} is safe ${code}`, async () => {
    expect(await createHttpPlanSource(options(`${origin}/status-${status}`)).read(context, new Cancel())).toEqual({ success: false, error: { code } });
    expect(await createHttpDefinitionCatalog(options(`${origin}/status-${status}`), context).read(definition, new Cancel())).toEqual({
      success: false,
      error: { code: status === 404 ? "not-found" : "unavailable" },
    });
  });
}
for (const path of Object.keys(mutations)) {
  test(`real HTTP rejects incoherent ${path}`, async () => {
    const settings = options(`${origin}/${path}`);
    const unrelated = path === "auth" || path === "source";
    expect(await createHttpPlanSource(settings).read(context, new Cancel())).toEqual({
      success: false,
      error: { code: unrelated ? "unavailable" : "invalid-plan" },
    });
    expect(await createHttpDefinitionCatalog(settings, context).read(definition, new Cancel())).toEqual({
      success: false,
      error: { code: unrelated ? "unavailable" : "invalid-definition" },
    });
  });
}
for (const routingCase of Object.keys(routingCases)) {
  test(`real HTTP plan and definition routes reject ${routingCase}`, async () => {
    const base = options(origin);
    const settings = {
      ...base,
      resolveEndpoint: (request: Parameters<typeof base.resolveEndpoint>[0]) => ({
        ...base.resolveEndpoint(request),
        url: `${origin}/${request.kind}/${routingCase}`,
      }),
    };
    const before = requests.length;
    expect(await createHttpPlanSource(settings).read(context, new Cancel())).toEqual({ success: false, error: { code: "invalid-plan" } });
    expect(await createHttpDefinitionCatalog(settings, context).read(definition, new Cancel())).toEqual({
      success: false,
      error: { code: "invalid-definition" },
    });
    expect(requests.slice(before)).toEqual([`plan/${routingCase}`, `definition/${routingCase}`]);
  });
}
for (const path of ["bad-json", "declared", "oversize", "utf8", "redirect"]) {
  test(`real HTTP rejects ${path} without following redirects`, async () => {
    const result = await createHttpPlanSource(options(`${origin}/${path}`)).read(context, new Cancel());
    expect(result).toEqual({ success: false, error: { code: ["redirect", "utf8"].includes(path) ? "unavailable" : "invalid-plan" } });
    expect(redirected).toBe(0);
  });
}
test("catalog requires the exact requested ref", async () => {
  const catalog = createHttpDefinitionCatalog(options(`${origin}/plan`), context);
  expect(await catalog.read({ ...definition, definitionVersion: "2.0.0" }, new Cancel())).toEqual({ success: false, error: { code: "invalid-definition" } });
});
test("concurrent bound HTTP adapters with the same grant and distinct grants within an adapter do not supersede each other", async () => {
  const source = createHttpPlanSource(options(`${origin}/plan`));
  const other = createHttpPlanSource(options(`${origin}/bound-other-route`));
  const contexts = [context, { authorizationId: "grant-b" }, context];
  const results = await Promise.all(contexts.map((entry, index) => (index === 2 ? other : source).read(entry, new Cancel())));
  expect(results).toEqual(contexts.map((entry) => ({ success: true, data: plan(entry) })));
  const before = requests.length;
  await source.read(context, new Cancel());
  await source.read(context, new Cancel());
  expect(requests.length - before).toBe(2);
});
test("mandatory origin trust and metadata denial fail closed before HTTP", async () => {
  const base = options(`${origin}/plan`);
  const before = requests.length;
  const source = createHttpPlanSource({ ...base, resolveEndpoint: () => ({ url: "https://untrusted.invalid/private?secret=credential", headers: {} }) });
  expect(await source.read(context, new Cancel())).toEqual({ success: false, error: { code: "unavailable" } });
  expect(await createHttpPlanSource(base).read({ ...context, authorizationId: "metadata-denied" }, new Cancel())).toEqual({
    success: false,
    error: { code: "unavailable" },
  });
  expect(requests.length).toBe(before);
});
