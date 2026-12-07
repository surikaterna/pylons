import { expect, spyOn, test } from "bun:test";
import type { ArtifactLoader } from "@pylons/contracts";
import { resolvedPlan, state } from "../../apps/fixture-server/state.js";
import { reference, type Tenant, validation } from "../../apps/shared/domain.js";
import { parseArtifacts } from "../../apps/shared/source.js";
import { handle } from "../../apps/web-server/http.js";
import { probeHost } from "./core-probe.js";

const artifacts = parseArtifacts(
  ["basic-validation", "reference-required"].flatMap((plugin) =>
    ["browser", "server"].map((target) => ({ plugin, target, file: `artifacts/${plugin}/${target}.js`, bytes: 100, sha256: "a".repeat(64) })),
  ),
);
const document = { title: "valid document", reference: "ref" };
const discoveryFailure = { code: 2, error: "discovery-failed" };

function barrier() {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  return { entered, release };
}

function source() {
  const mode = { offline: false, revision: "r1" };
  const paths: string[] = [];
  const fixture = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request): Response {
      const { pathname } = new URL(request.url);
      const tenant = pathname.endsWith("/a") ? "a" : "b";
      paths.push(pathname);
      if (mode.offline && tenant === "a") return new Response(null, { status: 503 });
      const selected = state(Date.now() + 30000);
      selected.revision = mode.revision;
      return Response.json(resolvedPlan("server", tenant, fixture.url.href, artifacts, selected));
    },
  });
  return { mode, paths, fixture };
}

function provider() {
  const held = barrier();
  let holdNext = false;
  const loader: ArtifactLoader = {
    async load({ definition }) {
      const capability = definition.identity.pluginId === "reference-required" ? reference : validation;
      return {
        success: true,
        data: {
          async activate({ providers }) {
            providers.register(capability, {
              async invoke() {
                if (holdNext) {
                  holdNext = false;
                  held.entered.resolve();
                  await held.release.promise;
                }
                return { success: true, data: { valid: true } };
              },
            });
            return { success: true, data: { cleanup: async () => ({ success: true, data: undefined }) } };
          },
        },
      };
    },
  };
  return { loader, held, holdNext: () => (holdNext = true) };
}

function setup() {
  const { mode, paths, fixture } = source();
  const { loader, held, holdNext } = provider();
  const { host, runtime, policy } = probeHost("a", "server", fixture.url.href, loader, artifacts);
  host.initializeSecurity(true);
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => handle(host, request, () => {}) });
  const pending = new Set<ReturnType<typeof barrier>>();
  const submitted = new Map<string, () => void>();
  const apply = runtime.apply;
  const applySpy = spyOn(runtime, "apply").mockImplementation((plan) => {
    const result = apply(plan);
    submitted.get(plan.inventory.revision)?.();
    return result;
  });
  const evaluate = policy.evaluate.bind(policy);
  const policySpy = spyOn(policy, "evaluate");
  return {
    mode,
    paths,
    host,
    held,
    holdNext,
    validate: (tenant: Tenant = "a") => send(server.url, "/validate", `${tenant}-alice`, document),
    operator: (op: string) => send(server.url, "/__demo", "demo-operator", { op, tenant: "a" }),
    nextApply(revision: string, reject = false) {
      const gate = barrier();
      const queued = Promise.withResolvers<void>();
      submitted.set(revision, queued.resolve);
      pending.add(gate);
      policySpy.mockImplementationOnce(async (request) => {
        gate.entered.resolve();
        await gate.release.promise;
        if (reject) throw new Error("policy unavailable");
        return evaluate(request);
      });
      return { queued: queued.promise, entered: gate.entered.promise, release: gate.release.resolve };
    },
    async close() {
      held.release.resolve();
      for (const gate of pending) gate.release.resolve();
      await host.shutdown();
      await server.stop(true);
      await fixture.stop(true);
      applySpy.mockRestore();
      policySpy.mockRestore();
    },
  };
}

async function send(origin: URL, path: string, token: string, body: object) {
  const response = await fetch(new URL(path, origin), {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4500),
  });
  return [response.status, await response.json()];
}

test("HTTP apply times out in Core preparation; only fresh Web requests may reuse the incumbent", async () => {
  const web = setup();
  try {
    expect(await web.validate()).toEqual([200, { code: 0 }]);
    expect(await web.validate("b")).toEqual([200, { code: 0 }]);
    const incumbent = web.host.describe("a");
    web.holdNext();
    const inFlight = web.validate();
    await web.held.entered.promise;
    const candidate = web.nextApply("r1");
    const refresh = web.operator("refresh");
    await candidate.entered;
    web.mode.offline = true;
    expect(await inFlight).toEqual([503, discoveryFailure]);
    expect(await web.validate("b")).toEqual([200, { code: 0 }]);
    expect(await refresh).toEqual([200, { success: false, error: { code: "timeout" } }]);
    expect(web.host.describe("a")).toEqual(incumbent);
    expect(await web.host.validate("a-alice", document)).toEqual({ code: 0 });
    const reads = [...web.paths];
    expect(await web.validate()).toEqual([200, { code: 0 }]);
    expect(web.paths).toEqual(reads);
  } finally {
    await web.close();
  }
});

for (const [firstRejected, secondRejected] of [
  [false, true],
  [true, false],
  [true, true],
]) {
  test(`HTTP FIFO apply keeps Web closed until both settle (reject first=${firstRejected}, second=${secondRejected})`, async () => {
    const web = setup();
    try {
      expect(await web.validate()).toEqual([200, { code: 0 }]);
      web.mode.revision = "r2";
      const firstGate = web.nextApply("r2", firstRejected);
      const first = web.operator("refresh");
      await firstGate.entered;
      web.mode.revision = "r3";
      const secondGate = web.nextApply("r3", secondRejected);
      const second = web.operator("refresh");
      await secondGate.queued;
      web.mode.offline = true;
      firstGate.release();
      await secondGate.entered;
      expect(await first).toEqual([200, { success: false, error: { code: "cancelled" } }]);
      expect(await web.validate()).toEqual([503, discoveryFailure]);
      secondGate.release();
      expect(await second).toEqual([200, secondRejected ? { success: false, error: { code: "unavailable" } } : { success: true }]);
      expect(await web.host.validate("a-alice", document)).toEqual({ code: 0 });
      const reads = web.paths.length;
      const bothRejected = firstRejected && secondRejected;
      expect(await web.validate()).toEqual(bothRejected ? [200, { code: 0 }] : [503, discoveryFailure]);
      expect(web.paths.length).toBe(reads + (bothRejected ? 0 : 1));
      web.mode.offline = false;
      expect(await web.validate()).toEqual([200, { code: 0 }]);
    } finally {
      await web.close();
    }
  });
}

for (const action of ["revoke", "shutdown"]) {
  test(`HTTP ${action} withdraws the incumbent while a preparation failure is pending`, async () => {
    const web = setup();
    try {
      expect(await web.validate()).toEqual([200, { code: 0 }]);
      expect(await web.validate("b")).toEqual([200, { code: 0 }]);
      const candidate = web.nextApply("r1", true);
      const refresh = web.operator("refresh");
      await candidate.entered;
      web.mode.offline = true;
      expect((await web.operator(action))[0]).toBe(200);
      expect(await refresh).toEqual([200, { success: false, error: { code: "cancelled" } }]);
      candidate.release();
      expect(await web.validate()).toEqual([503, discoveryFailure]);
      expect(await web.validate("b")).toEqual(action === "revoke" ? [200, { code: 0 }] : [503, discoveryFailure]);
    } finally {
      await web.close();
    }
  });
}
