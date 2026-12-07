import { expect, test } from "bun:test";
import type { ActivatedInstance, ActivationContext, ActivationFailure, ArtifactLoader, Result } from "@pylons/contracts";
import { capability, capabilityDependency, deferred, extension, harness, plan, pluginDependency, request, signal } from "./fixtures.js";

function boundRuntime(value: number) {
  const candidate = plan([{ id: "base", entries: [extension()], value }]);
  const [definition] = candidate.definitions;
  if (!definition) throw new Error("Missing fixture definition");
  const fixture = harness(
    candidate,
    {},
    {
      policy: {
        async evaluate(request) {
          expect(request.definition).toBe(definition);
          expect(request.context).toEqual({ authorizationId: "verified" });
          return { kind: "allow" };
        },
      },
    },
  );
  return { ...fixture, candidate };
}

test("same grant, plugin and generation identify no shared runtime state", async () => {
  const a = boundRuntime(3);
  const b = boundRuntime(8);
  await Promise.all([a.runtime.apply(a.candidate), b.runtime.apply(b.candidate)]);
  await Promise.all([a.runtime.demand(capability, signal()), b.runtime.demand(capability, signal())]);
  expect(a.runtime.snapshots()[0]?.generation).toEqual(b.runtime.snapshots()[0]?.generation);
  expect(a.runtime.snapshots()[0]?.generation.generationId).toBeDefined();
  const results = await Promise.all([
    a.runtime.invoke(capability, null, request("alice")),
    b.runtime.invoke(capability, null, request("bob")),
    a.runtime.invoke(capability, null, request("carol")),
  ]);
  expect(results).toEqual([
    {
      success: true,
      data: { input: null, values: { minimum: 3 }, label: "alice" },
    },
    { success: true, data: { input: null, values: { minimum: 8 }, label: "bob" } },
    {
      success: true,
      data: { input: null, values: { minimum: 3 }, label: "carol" },
    },
  ]);
  await a.runtime.revoke();
  expect((await a.runtime.invoke(capability, null, request())).success).toBe(false);
  expect([a.counts().cleanups, b.counts().cleanups]).toEqual([1, 0]);
  await a.runtime.shutdown();
  expect(await a.runtime.apply(a.candidate)).toEqual({ success: false, error: { code: "closed" } });
  expect((await b.runtime.invoke(capability, null, request())).success).toBe(true);
  await b.runtime.shutdown();
  expect([a.counts().cleanups, b.counts().cleanups]).toEqual([1, 1]);
});

test("required capability providers initialize before dependents; unrelated graph survives cycles", async () => {
  const base = { capabilityId: "base", contractVersion: "opaque" };
  const order: string[] = [];
  const initial = plan([
    { id: "consumer", entries: [extension()], dependencies: [capabilityDependency(base)] },
    { id: "provider", entries: [extension("provider", [], [base])] },
    { id: "cycle", entries: [extension("cycle", [], [])], dependencies: [pluginDependency("cycle")] },
  ]);
  const h = harness(initial, {
    async activate(context) {
      const id = context.generation.definition.pluginId;
      order.push(id);
      context.providers.register(id === "provider" ? base : capability, {
        async invoke() {
          return { success: true, data: null };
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
  });
  await h.runtime.apply(initial);
  expect((await h.runtime.demand(capability, signal())).success).toBe(true);
  expect(order).toEqual(["provider", "consumer"]);
  expect(h.runtime.snapshots().find((snapshot) => snapshot.generation.definition.pluginId === "cycle")?.failureCode).toBe("dependency-cycle");
  await h.runtime.shutdown();
});

test("mandatory security startup gates invocation independently of provider readiness", async () => {
  const security = { capabilityId: "security", contractVersion: "opaque" };
  const initial = plan([
    { id: "base", entries: [extension()] },
    { id: "security", entries: [{ ...extension("security", [], [security]), activation: { kind: "startup" } }] },
  ]);
  const h = harness(initial, {}, { securityStartupCapabilities: [security] });
  await h.runtime.apply(initial);
  await h.runtime.demand(capability, signal());
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  expect((await h.runtime.startup()).success).toBe(true);
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(true);
  await h.runtime.shutdown();
  const missing = harness(undefined, {}, { securityStartupCapabilities: [security] });
  await missing.runtime.apply(plan());
  await missing.runtime.demand(capability, signal());
  expect((await missing.runtime.startup()).success).toBe(false);
  expect((await missing.runtime.invoke(capability, null, request())).success).toBe(false);
  await missing.runtime.shutdown();
});

test("external ready host capability is distinct from self-readiness", async () => {
  const external = { capabilityId: "external", contractVersion: "opaque" };
  let ready = true;
  const initial = plan([{ id: "base", entries: [extension()], dependencies: [capabilityDependency(external)] }]);
  const h = harness(
    initial,
    {},
    {
      hostCapabilities: [
        {
          capability: external,
          provider: {
            async invoke() {
              return { success: true, data: null };
            },
          },
          isReady: () => ready,
        },
      ],
    },
  );
  await h.runtime.apply(initial);
  expect((await h.runtime.demand(capability, signal())).success).toBe(true);
  ready = false;
  expect((await h.runtime.invoke(capability, null, request())).success).toBe(false);
  await h.runtime.shutdown();
});

test("policy/compatibility rejection happens before any load", async () => {
  const rejected = harness(undefined, {
    async policy() {
      return { kind: "deny", code: "untrusted" };
    },
  });
  await rejected.runtime.apply(plan());
  expect((await rejected.runtime.demand(capability, signal())).success).toBe(false);
  expect(rejected.counts().loads).toBe(0);
  await rejected.runtime.shutdown();
  const mismatch = harness(undefined, {}, { hostContractVersion: "^opaque" });
  await mismatch.runtime.apply(plan());
  expect((await mismatch.runtime.demand(capability, signal())).success).toBe(false);
  expect(mismatch.counts().loads).toBe(0);
  await mismatch.runtime.shutdown();
});

test("shutdown during loader await prevents activate", async () => {
  const started = deferred<undefined>();
  const completion =
    deferred<Result<{ activate(context: ActivationContext): Promise<Result<ActivatedInstance, ActivationFailure>> }, { readonly code: "load-failed" }>>();
  let activates = 0;
  const loader: ArtifactLoader = {
    async load() {
      started.resolve(undefined);
      return completion.promise;
    },
  };
  const h = harness(undefined, {}, { loader });
  await h.runtime.apply(plan());
  const demand = h.runtime.demand(capability, signal());
  await started.promise;
  await h.runtime.shutdown();
  completion.resolve({
    success: true,
    data: {
      async activate() {
        activates++;
        return { success: false, error: { code: "initialization-failed" } };
      },
    },
  });
  expect((await demand).success).toBe(false);
  expect(activates).toBe(0);
  expect(h.clock.pending).toBe(0);
});

test("required plugins are exact enabled definitions, never merely installed or another version", async () => {
  for (const provider of [
    { id: "provider", enabled: false },
    { id: "provider", version: "v2" },
  ]) {
    const initial = plan([{ id: "base", entries: [extension()], dependencies: [pluginDependency("provider")] }, provider]);
    const h = harness(initial);
    await h.runtime.apply(initial);
    expect((await h.runtime.demand(capability, signal())).success).toBe(false);
    expect(h.counts().loads).toBe(0);
    await h.runtime.shutdown();
  }
});
