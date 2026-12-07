import { expect, spyOn, test } from "bun:test";
import type { ArtifactLoader } from "@pylons/contracts";
import type { HttpTransport } from "@pylons/source-http";
import { resolvedPlan, state } from "../../apps/fixture-server/state.js";
import { type Tenant, validation } from "../../apps/shared/domain.js";
import { DemoHost } from "../../apps/shared/host.js";
import { parseArtifacts } from "../../apps/shared/source.js";
import { probeHost } from "./core-probe.js";

const origin = "http://127.0.0.1:1234/";
const artifacts = parseArtifacts(
  ["basic-validation", "reference-required"].flatMap((plugin) =>
    ["browser", "server"].map((target) => ({ plugin, target, file: `artifacts/${plugin}/${target}.js`, bytes: 100, sha256: "a".repeat(64) })),
  ),
);
const loader: ArtifactLoader = {
  async load() {
    return {
      success: true,
      data: {
        async activate({ providers }) {
          providers.register(validation, {
            async invoke() {
              return { success: true, data: { valid: true } };
            },
          });
          return {
            success: true,
            data: {
              async cleanup() {
                return { success: true, data: undefined };
              },
            },
          };
        },
      },
    };
  },
};

function body(scope: Tenant, revision: string, url = origin) {
  const selected = state(Date.now() + 10000);
  selected.revision = revision;
  return JSON.stringify(resolvedPlan("cli", scope, url, artifacts, selected));
}

function holdingTransport() {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let first = true;
  const transport: HttpTransport = {
    async read({ endpoint, cancellation }) {
      const scope = endpoint.url.endsWith("/a") ? "a" : "b";
      if (scope !== "a" || !first) return { success: true, data: { status: 200, body: body(scope, "new") } };
      first = false;
      entered.resolve();
      await release.promise;
      expect(cancellation.cancelled).toBe(true);
      finished.resolve();
      return { success: true, data: { status: 200, body: body("a", "old") } };
    },
  };
  return { transport, entered: entered.promise, release: release.resolve, finished: finished.promise };
}

test("overlapping acquisition cannot apply the older read even if transport ignores abort", async () => {
  const held = holdingTransport();
  const { host, runtime } = probeHost("a", "cli", origin, loader, artifacts, held.transport);
  const apply = spyOn(runtime, "apply");
  try {
    const old = host.refresh("a");
    await held.entered;
    expect((await host.discover("a")).response()).toMatchObject({ result: { success: true }, catalog: [true] });
    held.release();
    await held.finished;
    expect((await old).response().result).toMatchObject({ success: false, error: { code: "cancelled" } });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(host.describe("a").snapshots[0]?.generation.desiredRevision).toBe("new");
  } finally {
    held.release();
    await host.shutdown();
  }
});

for (const action of ["revoke", "shutdown", "signout"]) {
  test(`in-flight read cannot apply after ${action}; unaffected routes remain usable`, async () => {
    const held = holdingTransport();
    const { host, runtime } = probeHost("a", "cli", origin, loader, artifacts, held.transport);
    const apply = spyOn(runtime, "apply");
    try {
      host.initializeSecurity(true);
      const old = host.refresh("a");
      await held.entered;
      const other = host.refresh("b");
      if (action === "signout") {
        host.initializeSecurity(false);
        host.initializeSecurity(true);
      } else {
        await host.command({ op: action, tenant: "a" });
      }
      held.release();
      await held.finished;
      expect((await old).response().result).toMatchObject({ success: false, error: { code: "cancelled" } });
      expect(apply).not.toHaveBeenCalled();
      expect(host.describe("a").metadata).toEqual([]);
      expect((await other).response().result.success).toBe(action === "revoke");
    } finally {
      held.release();
      await host.shutdown();
    }
  });
}

test("metadata diagnostics reentry happens after Core entry and fences catalog acceptance", async () => {
  const catalogPaths: string[] = [];
  const transport: HttpTransport = {
    async read({ endpoint }) {
      if (endpoint.url.includes("/catalog/")) catalogPaths.push(endpoint.url);
      return { success: true, data: { status: 200, body: body("a", "r1") } };
    },
  };
  const { host, runtime } = probeHost("a", "cli", origin, loader, artifacts, transport);
  const apply = spyOn(runtime, "apply");
  let revoked: Promise<unknown> | undefined;
  let callsAtNotification = 0;
  const sub = host.onDiagnostics(() => {
    if (revoked) return;
    callsAtNotification = apply.mock.calls.length;
    revoked = host.command({ op: "revoke", tenant: "a" });
  });
  try {
    expect((await host.discover("a")).response()).toEqual({ result: { success: false, error: { code: "cancelled" } }, catalog: [], metadata: [] });
    expect(await revoked).toMatchObject({ success: true });
    expect(callsAtNotification).toBe(1);
    expect(catalogPaths).toEqual([]);
    expect(host.describe("a").metadata).toEqual([]);
  } finally {
    sub.dispose();
    await host.shutdown();
  }
});

test("offline, malformed and unauthorized metadata never apply or revoke a callable incumbent", async () => {
  let mode = "valid";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(): Response {
      if (mode === "malformed") return new Response("{");
      if (mode === "401" || mode === "403") return new Response(null, { status: mode === "401" ? 401 : 403 });
      return new Response(body("a", "r1", server.url.href));
    },
  });
  const { host, runtime } = probeHost("a", "cli", server.url.href, loader, artifacts);
  const apply = spyOn(runtime, "apply");
  const revoke = spyOn(runtime, "revoke");
  const validate = () => host.validate("a-alice", { title: "title" });
  try {
    host.initializeSecurity(true);
    expect((await host.discover("a")).response().result.success).toBe(true);
    expect((await host.startup("a")).success).toBe(true);
    expect(await validate()).toEqual({ code: 0 });
    const events = host.report().events;
    apply.mockClear();
    for (mode of ["401", "403", "malformed", "offline"]) {
      if (mode === "offline") await server.stop(true);
      const expected = mode === "malformed" ? "invalid-plan" : "unavailable";
      expect((await host.refresh("a")).response().result).toEqual({ success: false, error: { code: expected } });
      expect(host.report().sourceOutcomes.at(-1)).toMatchObject({ scope: "a", operation: "plan", code: expected });
      expect(host.report().events).toEqual(events);
      expect(await validate()).toEqual({ code: 0 });
    }
    expect(apply).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  } finally {
    await host.shutdown();
    await server.stop(true);
  }
});

test("a successful HTTP read whose host grant window elapses before Core entry never applies", async () => {
  let samplesAfterTransport = 0;
  let delivered = false;
  const transport: HttpTransport = {
    async read() {
      const data = { status: 200, body: body("a", "r1") };
      delivered = true;
      return { success: true, data };
    },
  };
  const { host, runtime } = probeHost("a", "cli", origin, loader, artifacts, transport);
  const now = host.clock.now.bind(host.clock);
  // The source checks the clock twice after transport; advance only at host acceptance.
  const clock = spyOn(host.clock, "now").mockImplementation(() => now() + (delivered && ++samplesAfterTransport >= 3 ? 1001 : 0));
  const apply = spyOn(runtime, "apply");
  const revoke = spyOn(runtime, "revoke");
  try {
    expect((await host.refresh("a")).response().result).toEqual({ success: false, error: { code: "unavailable" } });
    expect(host.report().sourceOutcomes.at(-1)).toMatchObject({ operation: "plan", code: "unavailable" });
    expect(apply).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    expect(host.report().events).toEqual([]);
  } finally {
    clock.mockRestore();
    await host.shutdown();
  }
});

test("newer metadata fences a pending catalog and an already-returned display receipt", async () => {
  const catalogEntered = Promise.withResolvers<void>();
  const catalogRelease = Promise.withResolvers<void>();
  const catalogFinished = Promise.withResolvers<void>();
  const transport: HttpTransport = {
    async read({ endpoint, cancellation }) {
      if (endpoint.url.includes("/catalog/")) {
        catalogEntered.resolve();
        await catalogRelease.promise;
        expect(cancellation.cancelled).toBe(true);
        catalogFinished.resolve();
      }
      return { success: true, data: { status: 200, body: body("a", "r1") } };
    },
  };
  const host = new DemoHost("cli", origin, loader, artifacts, transport);
  try {
    const previous = await host.refresh("a");
    const discovery = host.discover("a");
    await catalogEntered.promise;
    expect(previous.response().result.success).toBe(false);
    expect((await host.refresh("a")).response().result.success).toBe(true);
    catalogRelease.resolve();
    await catalogFinished.promise;
    expect((await discovery).response()).toMatchObject({ result: { success: false, error: { code: "cancelled" } }, catalog: [], metadata: [] });
    expect(host.report().sourceOutcomes.some(({ operation }) => operation === "catalog")).toBe(false);
  } finally {
    catalogRelease.resolve();
    await host.shutdown();
  }
});

for (const change of ["signout", "superseded"]) {
  test(`browser readiness is owned by current receipts even when Core startup completes after ${change}`, async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let revision = "first";
    const transport: HttpTransport = {
      async read({ endpoint }) {
        const selected = state(Date.now() + 10000);
        selected.revision = endpoint.url.endsWith("/a") ? revision : "other";
        const plan = resolvedPlan("browser", endpoint.url.endsWith("/a") ? "a" : "b", origin, artifacts, selected);
        return { success: true, data: { status: 200, body: JSON.stringify(plan) } };
      },
    };
    const { host, runtime } = probeHost("a", "browser", origin, loader, artifacts, transport);
    const startup = runtime.startup;
    const started = spyOn(runtime, "startup").mockImplementationOnce(async () => {
      const result = await startup();
      expect(result.success).toBe(true);
      entered.resolve();
      await release.promise;
      return result;
    });
    const pending = [host.discover("a"), host.discover("b")];
    try {
      await Promise.race([
        entered.promise,
        Promise.all(pending).then(() => {
          throw new Error("Browser acquisitions ended before Core startup");
        }),
      ]);
      expect(host.report().security).toBe(false);
      expect(await host.validate("a-alice", { title: "title" })).toEqual({ code: 2, error: "security-not-ready" });
      if (change === "signout") host.initializeSecurity(false);
      else {
        revision = "replacement";
        expect((await host.refresh("a")).response().result.success).toBe(true);
        expect(host.report().security).toBe(true);
      }
      release.resolve();
      await Promise.all(pending);
      expect(host.browserStartup).toBe(change === "signout" ? "signed-out" : "ready");
      expect(host.report().security).toBe(change === "superseded");
      expect(started).toHaveBeenCalledTimes(change === "signout" ? 1 : 2);
    } finally {
      release.resolve();
      await Promise.all(pending);
      await host.shutdown();
    }
  });
}
