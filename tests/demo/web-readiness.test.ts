import { expect, spyOn, test } from "bun:test";
import type { ArtifactLoader } from "@pylons/contracts";
import type { HttpTransport } from "@pylons/source-http";
import { resolvedPlan, state } from "../../apps/fixture-server/state.js";
import { reference, type Tenant, validation } from "../../apps/shared/domain.js";
import { parseArtifacts } from "../../apps/shared/source.js";
import { handle } from "../../apps/web-server/http.js";
import { probeHost } from "./core-probe.js";

const origin = "http://127.0.0.1:1234/";
const artifacts = parseArtifacts(
  ["basic-validation", "reference-required"].flatMap((plugin) =>
    ["browser", "server"].map((target) => ({ plugin, target, file: `artifacts/${plugin}/${target}.js`, bytes: 100, sha256: "a".repeat(64) })),
  ),
);
const unavailable = { code: 2, error: "discovery-failed" };

function harness() {
  const catalogEntered = Promise.withResolvers<void>();
  const releaseCatalog = Promise.withResolvers<void>();
  const mode = { holdCatalog: false, failCatalog: false, failPlan: false, revision: "r1" };
  const paths: string[] = [];
  const calls: string[] = [];
  const transport: HttpTransport = {
    async read({ endpoint }) {
      const { pathname } = new URL(endpoint.url);
      const scope = pathname.endsWith("/a") ? "a" : "b";
      const catalog = pathname.startsWith("/catalog/");
      paths.push(pathname);
      if (catalog && scope === "a" && mode.holdCatalog) {
        catalogEntered.resolve();
        await releaseCatalog.promise;
      }
      const status = scope === "a" && (catalog ? mode.failCatalog : mode.failPlan) ? 503 : 200;
      const selected = state(Date.now() + 10000);
      selected.revision = mode.revision;
      return { success: true, data: { status, body: JSON.stringify(resolvedPlan("server", scope, origin, artifacts, selected)) } };
    },
  };
  const loader: ArtifactLoader = {
    async load({ definition }) {
      const plugin = definition.identity.pluginId;
      const capability = plugin === "reference-required" ? reference : validation;
      return {
        success: true,
        data: {
          async activate({ providers }) {
            providers.register(capability, {
              async invoke() {
                calls.push(plugin);
                return { success: true, data: { valid: true } };
              },
            });
            return { success: true, data: { cleanup: async () => ({ success: true, data: undefined }) } };
          },
        },
      };
    },
  };
  return { catalogEntered, releaseCatalog, mode, paths, calls, transport, loader };
}

function setup() {
  const control = harness();
  const { host, runtime } = probeHost("a", "server", origin, control.loader, artifacts, control.transport);
  host.initializeSecurity(true);
  const demand = spyOn(runtime, "demand");
  const invoke = spyOn(runtime, "invoke");
  const startup = spyOn(runtime, "startup");
  const request = (path: string, token: string, body: object) =>
    handle(host, new Request(`${origin}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), () => {});
  return {
    ...control,
    host,
    runtime,
    demand,
    invoke,
    startup,
    validate: (scope: Tenant = "a", query = "") => request(`validate${query}`, `${scope}-alice`, { title: "title", reference: "ref" }),
    operator: (op: string, body: object = {}) => request("__demo", "demo-operator", { op, ...body }),
  };
}

async function expectResponse(pending: Promise<Response>, status: number, body: object) {
  const response = await pending;
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual(body);
}

function expectNoDispatch(web: ReturnType<typeof setup>) {
  expect(web.demand).not.toHaveBeenCalled();
  expect(web.invoke).not.toHaveBeenCalled();
}

test("overlapping cold requests await one catalog and cannot dispatch after its failure", async () => {
  const web = setup();
  web.mode.holdCatalog = true;
  web.mode.failCatalog = true;
  const first = web.validate();
  let second: Promise<Response> | undefined;
  try {
    await web.catalogEntered.promise;
    expect(web.host.describe("a").metadata).toHaveLength(1);
    second = web.validate();
    // Tenant B completes independently while both tenant A requests are held.
    await expectResponse(web.validate("b"), 200, { code: 0 });
    expectNoDispatch(web);
    expect(web.startup).not.toHaveBeenCalled();
    expect(web.paths.filter((path) => path.endsWith("/a"))).toEqual(["/metadata/server/a", "/catalog/server/a"]);
    web.releaseCatalog.resolve();
    await Promise.all([expectResponse(first, 503, unavailable), expectResponse(second, 503, unavailable)]);
    await expectResponse(web.validate(), 503, unavailable);
    expectNoDispatch(web);
    web.mode.failCatalog = false;
    await expectResponse(web.validate(), 200, { code: 0 });
    expect(web.startup).toHaveBeenCalledTimes(1);
    expect(web.invoke).toHaveBeenCalledTimes(1);
  } finally {
    web.releaseCatalog.resolve();
    await Promise.all([first, second]);
    await web.host.shutdown();
  }
});

test("startup denial does not confer readiness; a successful retry survives a later failed fetch", async () => {
  const web = setup();
  web.startup.mockResolvedValueOnce({ success: false, error: { code: "blocked" } });
  try {
    await expectResponse(web.validate("a", "?tenant=b"), 403, { error: "denied" });
    expect(web.paths).toEqual([]);
    await expectResponse(web.validate(), 503, unavailable);
    expectNoDispatch(web);
    await expectResponse(web.validate(), 200, { code: 0 });
    expect(web.startup).toHaveBeenCalledTimes(2);
    web.mode.failPlan = web.mode.failCatalog = true;
    await expectResponse(web.operator("refresh", { tenant: "a" }), 200, { success: false, error: { code: "unavailable" } });
    const reads = web.paths.slice();
    await expectResponse(web.validate(), 200, { code: 0 });
    expect(web.paths).toEqual(reads);
    expect(web.invoke).toHaveBeenCalledTimes(2);
  } finally {
    await web.host.shutdown();
  }
});

test("overlapping cold requests share successful startup and dispatch independently", async () => {
  const web = setup();
  web.mode.holdCatalog = true;
  const first = web.validate();
  let second: Promise<Response> | undefined;
  try {
    await web.catalogEntered.promise;
    second = web.validate();
    web.releaseCatalog.resolve();
    await Promise.all([expectResponse(first, 200, { code: 0 }), expectResponse(second, 200, { code: 0 })]);
    expect(web.paths).toEqual(["/metadata/server/a", "/catalog/server/a"]);
    expect(web.startup).toHaveBeenCalledTimes(1);
    expect(web.calls).toEqual(["basic-validation", "basic-validation"]);
  } finally {
    web.releaseCatalog.resolve();
    await Promise.all([first, second]);
    await web.host.shutdown();
  }
});

for (const change of ["revoke", "signout", "shutdown", "replace"]) {
  test(`in-flight web startup cannot confer readiness across ${change}`, async () => {
    const web = setup();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    web.startup.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      return { success: true, data: undefined };
    });
    const pending = web.validate();
    try {
      await entered.promise;
      web.mode.failCatalog = true;
      if (change === "signout") {
        await web.operator("security", { ready: false });
        await web.operator("security", { ready: true });
      } else if (change === "replace") {
        web.mode.revision = "r2";
        await expectResponse(web.operator("refresh"), 200, { success: true });
      } else await web.operator(change, { tenant: "a" });
      const recovers = change === "signout" || change === "replace";
      if (recovers) await expectResponse(web.validate(), 503, unavailable);
      expectNoDispatch(web);
      if (recovers) {
        web.mode.failCatalog = false;
        await expectResponse(web.validate(), 200, { code: 0 });
      }
      release.resolve();
      await expectResponse(pending, 503, unavailable);
      expect(web.invoke).toHaveBeenCalledTimes(recovers ? 1 : 0);
      web.mode.failCatalog = true;
      if (recovers) await expectResponse(web.validate(), 200, { code: 0 });
      else await expectResponse(web.validate(), 503, unavailable);
      if (change !== "shutdown") await expectResponse(web.validate("b"), 200, { code: 0 });
    } finally {
      release.resolve();
      await pending;
      await web.host.shutdown();
    }
  });
}

test("issuing a replacement fences warm dispatch before the replacement apply settles", async () => {
  const web = setup();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let replacement: Promise<Response> | undefined;
  try {
    await expectResponse(web.validate(), 200, { code: 0 });
    web.demand.mockClear();
    web.invoke.mockClear();
    const apply = web.runtime.apply;
    spyOn(web.runtime, "apply").mockImplementationOnce(async (plan) => {
      entered.resolve();
      await release.promise;
      return apply(plan);
    });
    web.mode.revision = "r2";
    replacement = web.operator("refresh");
    await entered.promise;
    web.mode.failPlan = true;
    await expectResponse(web.validate(), 503, unavailable);
    expectNoDispatch(web);
    release.resolve();
    const result = await replacement;
    expect(result.status).toBe(200);
    web.mode.failPlan = false;
    await expectResponse(web.validate(), 200, { code: 0 });
  } finally {
    release.resolve();
    await replacement;
    await web.host.shutdown();
  }
});

test("a diagnostics observer can replace the catalog receipt before Web startup", async () => {
  const web = setup();
  let replacement: Promise<unknown> | undefined;
  const subscription = web.host.onDiagnostics(() => {
    const outcome = web.host.report().sourceOutcomes.at(-1);
    if (replacement || outcome?.scope !== "a" || outcome.operation !== "catalog") return;
    replacement = web.host.command({ op: "refresh", tenant: "a" });
  });
  try {
    await expectResponse(web.validate(), 503, unavailable);
    expect(await replacement).toEqual({ success: true });
    expectNoDispatch(web);
    expect(web.startup).not.toHaveBeenCalled();
    subscription.dispose();
    await expectResponse(web.validate(), 200, { code: 0 });
  } finally {
    subscription.dispose();
    await web.host.shutdown();
  }
});
