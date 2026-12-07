import { expect, spyOn, test } from "bun:test";
import { type ArtifactLoader, type Capability, type InvocationContext, parsePluginDefinition } from "@pylons/contracts";
import type { Runtime } from "@pylons/core";
import { readHttpPlan } from "@pylons/source-http";
import { control } from "../../apps/fixture-server/control.js";
import { resolvedPlan, state } from "../../apps/fixture-server/state.js";
import { authenticate, SecurityPolicy } from "../../apps/shared/authority.js";
import { type Artifact, artifactFor, binding, definition } from "../../apps/shared/definitions.js";
import { document, reference, validation, validResult } from "../../apps/shared/domain.js";
import { DemoHost } from "../../apps/shared/host.js";
import { HostClock, Signal } from "../../apps/shared/lifetime.js";
import { metadataPorts, parseArtifacts } from "../../apps/shared/source.js";
import { invocationTrace } from "../../apps/shared/trace-contract.js";
import { handle } from "../../apps/web-server/http.js";
import { probeHost } from "./core-probe.js";

const artifacts: readonly Artifact[] = ["basic-validation", "reference-required"]
  .flatMap((plugin) =>
    ["browser", "server"].map((target) => ({ plugin, target, file: `artifacts/${plugin}/${target}.js`, bytes: 100, sha256: "a".repeat(64) })),
  )
  .filter(artifactGuard);
function artifactGuard(value: { plugin: string; target: string; file: string; bytes: number; sha256: string }): value is Artifact {
  return (value.plugin === "basic-validation" || value.plugin === "reference-required") && (value.target === "browser" || value.target === "server");
}
test("private author manifests match canonical data-only HTTP definitions", async () => {
  for (const plugin of ["basic-validation", "reference-required"] satisfies readonly ("basic-validation" | "reference-required")[]) {
    const result = parsePluginDefinition(JSON.parse(await Bun.file(`plugins/${plugin}/manifest.json`).text()));
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual(definition(plugin));
  }
});
test("typed document shape is not bundled domain minimum/reference validation", () => {
  expect(document({ title: "" })).toBe(true);
  expect(document({ title: 3 })).toBe(false);
  expect(document({ title: "four", tenant: "b" })).toBe(false);
  expect(validResult({ valid: false })).toBe(false);
  expect(validResult({ valid: true })).toBe(true);
});
test("the app guard refuses mismatched tenants and disallowed capabilities before work", async () => {
  const policy = new SecurityPolicy();
  const credential = authenticate("b-alice");
  if (!credential) throw new Error("invalid-test");
  expect(policy.ready).toBe(false);
  const work = async () => true;
  expect(await policy.run("b", credential, [validation], false, work)).toBe(false);
  expect(policy.initialize(true)).toBe(true);
  expect(await policy.run("a", credential, [validation], false, work)).toBe(false);
  policy.denyReference(credential);
  expect(await policy.run("b", credential, [validation, reference], false, work)).toBe(false);
  expect(await policy.run("b", credential, [validation], false, work)).toBe(true);
  expect(policy.initialize(false)).toBe(false);
  expect(authenticate("SECRET_HEADER_SENTINEL")).toBeUndefined();
});

test("policy changes fence only affected in-flight calls and discard late success", async () => {
  const policy = new SecurityPolicy();
  const alice = authenticate("b-alice");
  const bob = authenticate("b-bob");
  if (!alice || !bob) throw new Error("invalid-test");
  policy.initialize(true);
  const release = Promise.withResolvers<void>();
  const run = (credential: typeof alice, capability: typeof reference) =>
    policy.run("b", credential, [capability], false, async ({ cancellation }) => {
      await release.promise;
      expect(cancellation.cancelled).toBe(credential === alice && capability === reference);
      return true;
    });
  const pending = [run(alice, reference), run(bob, reference), run(alice, validation)];
  policy.denyReference(alice);
  release.resolve();
  expect(await Promise.all(pending)).toEqual([false, true, true]);
});

test("operator mappings reject duplicate, malformed or mismatched generated identities", () => {
  expect(parseArtifacts(artifacts).length).toBe(4);
  expect(() => parseArtifacts([...artifacts, artifacts[0]])).toThrow();
  expect(() => parseArtifacts(artifacts.map((value) => ({ ...value, file: "artifacts/basic-validation/browser.js" })))).toThrow();
  const base = definition("basic-validation");
  expect(binding(artifactFor(artifacts, "basic-validation", "cli"), "http://127.0.0.1:1234/").integrity.digest).toBe("a".repeat(64));
  expect(base.extensions[0]?.provides).toEqual([validation]);
});
test("private mutation controls require operator authentication and preserve other scope", async () => {
  const scopes = { a: state(Date.now() + 1000), b: state(Date.now() + 1000) };
  const body = JSON.stringify({ tenant: "a", revision: "r2", values: { "basic-validation": { minLength: 8 } } });
  expect((await control(new Request("http://localhost/control", { method: "POST", body }), scopes)).status).toBe(401);
  expect(scopes.a.revision).toBe("r1");
  expect(
    (await control(new Request("http://localhost/control", { method: "POST", headers: { authorization: "Bearer demo-operator" }, body }), scopes)).status,
  ).toBe(200);
  expect(scopes.a.values["basic-validation"].minLength).toBe(8);
  expect(scopes.b.revision).toBe("r1");
});
test("actual public HTTP plan/catalog ports stay data-only and honor scoped provenance", async () => {
  let requests = 0;
  const selected = state(Date.now() + 10000);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request): Response {
      requests++;
      if (request.headers.get("authorization") !== "Bearer metadata-cli-a") return new Response(null, { status: 403 });
      return Response.json(resolvedPlan("cli", "a", server.url.href, artifacts, selected));
    },
  });
  const clock = new HostClock();
  try {
    const ports = metadataPorts(server.url.href, "cli", "a", clock);
    expect((await readHttpPlan(ports.options, ports.context, new Signal())).success).toBe(true);
    expect((await ports.catalog.read({ pluginId: "basic-validation", definitionVersion: "1" }, new Signal())).success).toBe(true);
    expect((await ports.catalog.read({ pluginId: "reference-required", definitionVersion: "1" }, new Signal())).success).toBe(false);
    const foreign = metadataPorts(server.url.href, "cli", "b", clock);
    expect((await readHttpPlan(foreign.options, foreign.context, new Signal())).success).toBe(false);
    expect(requests).toBe(4);
    expect(clock.pending).toBe(0);
  } finally {
    await server.stop(true);
  }
});

type Entry = { capability: Capability; context: InvocationContext };

function probeLoader(beforeLoad: (capability: Capability) => Promise<void>, invoke: (entry: Entry) => Promise<void>): ArtifactLoader {
  return {
    async load({ definition }) {
      const capability = definition.identity.pluginId === "reference-required" ? reference : validation;
      await beforeLoad(capability);
      return {
        success: true,
        data: {
          async activate({ providers: registrar }) {
            registrar.register(capability, {
              async invoke(_input, context) {
                await invoke({ capability, context });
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
}

async function withDemo(loader: ArtifactLoader, exercise: (host: DemoHost, runtime: Runtime) => Promise<void>) {
  const selected = state(Date.now() + 10000);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (): Response => Response.json(resolvedPlan("cli", "b", server.url.href, artifacts, selected)),
  });
  const { host, runtime } = probeHost("b", "cli", server.url.href, loader, artifacts);
  try {
    await exercise(host, runtime);
  } finally {
    await host.shutdown();
    await server.stop(true);
  }
}

const input = { title: "title", reference: "ref" };
const command = { op: "invoke", tenant: "b", capability: "reference", document: input };

async function whileHeld(entered: Promise<unknown>, pending: Promise<unknown>) {
  await Promise.race([
    entered,
    pending.then(() => {
      throw new Error("Validation ended before it reached the hold");
    }),
  ]);
}

async function checkScopedGuard(host: DemoHost, runtime: Runtime, entered: Promise<void>, release: () => void, providers: Entry[]) {
  const invoke = spyOn(runtime, "invoke");
  const demand = spyOn(runtime, "demand");
  const denied = { success: false, error: { code: "denied" } };
  try {
    expect(await host.command({ ...command, token: "b-alice" })).toEqual(denied);
    host.initializeSecurity(true);
    expect((await host.discover("b")).response().result.success).toBe(true);
    expect(await host.command({ ...command, token: "a-alice" })).toEqual(denied);
    expect((await host.validate("a-alice", input, false, "b")).code).toBe(2);
    expect(demand).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();

    const pending = host.validate("b-alice", input);
    await whileHeld(entered, pending);
    expect(await host.command({ op: "deny-reference", token: "b-alice" })).toEqual({ success: true });
    expect(await host.command({ ...command, token: "b-alice" })).toEqual(denied);
    release();
    expect((await pending).code).toBe(2);
    expect(invoke).not.toHaveBeenCalled();
    expect(providers).toEqual([]);
    demand.mockClear();
    expect((await host.validate("b-alice", input)).code).toBe(2);
    expect(demand).not.toHaveBeenCalled();

    expect((await runtime.demand(reference, new Signal())).success).toBe(true);
    expect(await host.command({ ...command, token: "b-bob" })).toMatchObject({ success: true });
    expect((await host.validate("b-alice", input, true)).code).toBe(0);
    expect(providers.map(({ capability }) => capability)).toEqual([reference, validation]);
    await host.command({ op: "revoke", tenant: "b" });
    invoke.mockClear();
    expect(await host.command({ ...command, token: "b-bob" })).toEqual(denied);
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    release();
  }
}

test("demo operations enforce scoped credential and capability before Core invoke or demand", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const providers: Entry[] = [];
  const loader = probeLoader(
    async (capability) => {
      if (capability !== reference) return;
      entered.resolve();
      await release.promise;
    },
    async (entry) => {
      providers.push(entry);
    },
  );
  await withDemo(loader, (host, runtime) => checkScopedGuard(host, runtime, entered.promise, release.resolve, providers));
});

for (const change of ["deny-reference", "withdraw", "readiness-cycle"] satisfies string[]) {
  test(`joined validation cannot accept after ${change} following reference completion`, async () => {
    const referenceDone = Promise.withResolvers<void>();
    const baseEntered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let holdBase = true;
    const loader = probeLoader(
      async () => {},
      async ({ capability }) => {
        if (capability !== validation || !holdBase) return;
        holdBase = false;
        baseEntered.resolve();
        await release.promise;
      },
    );
    await withDemo(loader, async (host, runtime) => {
      host.initializeSecurity(true);
      expect((await host.discover("b")).response().result.success).toBe(true);
      const invoke = runtime.invoke;
      runtime.invoke = (...args) =>
        invoke(...args).then((result) => {
          if (args[0] === reference && result.success) referenceDone.resolve();
          return result;
        });
      const pending = host.validate("b-alice", input);
      try {
        await whileHeld(Promise.all([referenceDone.promise, baseEntered.promise]), pending);
        if (change === "deny-reference") await host.command({ op: change, token: "b-alice" });
        else if (change === "withdraw") await host.command({ op: "revoke", tenant: "b" });
        else {
          host.initializeSecurity(false);
          host.initializeSecurity(true);
        }
        if (change !== "withdraw") expect((await host.validate("b-bob", input)).code).toBe(0);
        if (change === "deny-reference") expect((await host.validate("b-alice", input, true)).code).toBe(0);
        if (change === "readiness-cycle") expect((await host.validate("b-alice", input)).code).toBe(0);
        release.resolve();
        expect((await pending).code).toBe(2);
      } finally {
        release.resolve();
        await pending;
      }
    });
  });
}

test("actual demo providers receive caller-neutral context across different credentials", async () => {
  const entries: Entry[] = [];
  await withDemo(
    probeLoader(
      async () => {},
      async (entry) => {
        entries.push(entry);
      },
    ),
    async (host) => {
      host.initializeSecurity(true);
      expect((await host.discover("b")).response().result.success).toBe(true);
      for (const token of ["b-alice", "b-bob"]) expect(await host.validate(token, input)).toEqual({ code: 0 });
      expect(entries).toHaveLength(4);
      const ids = new Set<string | undefined>();
      for (const { context } of entries) {
        expect(Reflect.ownKeys(context)).toEqual(["cancellation", "hostContext"]);
        expect(context.hostContext).toEqual({ traceId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
        ids.add(invocationTrace(context).traceId);
      }
      expect(ids.size).toBe(4);
      expect(JSON.stringify(host.report())).not.toMatch(/[ab][:-](alice|bob)/);
    },
  );
});

test("demo HTTP keeps user route and operator credentials separate", async () => {
  const host = new DemoHost(
    "server",
    "http://127.0.0.1:1234/",
    {
      async load() {
        throw new Error("unexpected load");
      },
    },
    artifacts,
  );
  const request = (path: string, authorization: string) =>
    handle(
      host,
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { authorization },
        body: JSON.stringify({ op: "security", tenant: "a", ready: true }),
      }),
      () => {},
    );
  try {
    expect((await request("/validate", "Bearer invalid")).status).toBe(401);
    expect((await request("/validate?tenant=b", "Bearer a-alice")).status).toBe(403);
    expect((await request("/__demo", "Bearer a-alice")).status).toBe(404);
    expect(host.report().security).toBe(false);
    expect((await request("/__demo", "Bearer demo-operator")).status).toBe(200);
    expect(host.report().security).toBe(true);
  } finally {
    await host.shutdown();
  }
});

test("root shutdown is idempotent and attempts every explicitly owned disposer", async () => {
  const host = new DemoHost(
    "cli",
    "http://127.0.0.1:1234/",
    {
      async load() {
        return { success: false, error: { code: "denied" } };
      },
    },
    artifacts,
  );
  let attempts = 0;
  host.own(() => {
    attempts++;
    throw new Error("SECRET_ERROR_SENTINEL");
  });
  host.own(() => {
    attempts++;
  });
  await host.shutdown();
  await host.shutdown();
  expect(attempts).toBe(2);
  expect(host.report().rootsCleaned).toBe(2);
  expect(host.clock.pending).toBe(0);
});
