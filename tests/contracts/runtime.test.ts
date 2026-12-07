import { expect, test } from "bun:test";
import type {
  ActivationContext,
  AdmissionPolicy,
  ConfigReplacement,
  Host,
  InvocationContext,
  JsonValue,
  PluginFactory,
  Result,
} from "../../packages/contracts/src/index.js";
import { parseConfigSideband, parseResolvedPlan } from "../../packages/contracts/src/index.js";
import {
  cancellationFake,
  clockFake,
  eventFake,
  factoryFake,
  loaderFake,
  neverCancelled,
  observationFake,
  ownershipFake,
  registrarFake,
} from "../../packages/contracts/test/fakes.js";
import { binding, config, definition, extension, inventory, plan } from "../../packages/contracts/test/fixtures.js";

function parsedLoadFields() {
  const parsed = parseResolvedPlan(plan(true));
  if (!parsed.success) throw new Error("invalid plan fixture");
  const [definition] = parsed.data.definitions;
  const extension = definition?.extensions[0];
  const binding = parsed.data.inventory.installations[0]?.operatorBindings[0];
  if (!definition || !extension || !binding) throw new Error("missing artifact fixture");
  return { definition, extension, binding };
}

function activation(generationId: string, minimum: number, host: Host = "server") {
  const configuration = parseConfigSideband({ ...config(), values: { minimum } });
  if (!configuration.success) throw new Error("invalid config fixture");
  const registrar = registrarFake();
  const resources = ownershipFake();
  const context: ActivationContext = {
    generation: { definition: config().definition, generationId, desiredRevision: "revision-a" },
    host,
    configuration: configuration.data,
    cancellation: neverCancelled,
    providers: registrar.port,
    resources: resources.port,
  };
  return { context, registrar, resources };
}
function request(label: string): InvocationContext {
  return {
    cancellation: neverCancelled,
    hostContext: label,
  };
}

function expectedInvocation(label: string, generation: string, minimum: number): Result<JsonValue, never> {
  return {
    success: true,
    data: { input: null, config: { minimum }, generation, label },
  };
}

test.each<Host>([
  "server",
  "browser",
  "cli",
])("%s author seam: one reusable factory creates independent activations with immutable config and request-local labels", async (host) => {
  const contexts: ActivationContext[] = [];
  const loads: string[] = [];
  const loaded = await loaderFake(factoryFake(contexts), loads).load({
    ...parsedLoadFields(),
    host,
    cancellation: neverCancelled,
  });
  if (!loaded.success) throw new Error("fixture load");
  const left = activation("generation-a", 3, host);
  const right = activation("generation-b", 8, host);
  const [a, b] = await Promise.all([loaded.data.activate(left.context), loaded.data.activate(right.context)]);
  expect(a.success && b.success).toBe(true);
  const providerA = left.registrar.providers.get("validation");
  const providerB = right.registrar.providers.get("validation");
  if (!providerA || !providerB) throw new Error("fixture registration");
  const outputs = await Promise.all([
    providerA.invoke(null, request("alice")),
    providerB.invoke(null, request("bob")),
    providerA.invoke(null, request("carol")),
  ]);
  expect(outputs).toEqual([
    expectedInvocation("alice", "generation-a", 3),
    expectedInvocation("bob", "generation-b", 8),
    expectedInvocation("carol", "generation-a", 3),
  ]);
  expect(loads).toEqual([binding.artifactKey]);
  expect(contexts.length).toBe(2);
  expect(Object.isFrozen(left.context.configuration.values)).toBe(true);
  if (a.success) expect(await a.data.cleanup()).toEqual({ success: true, data: undefined });
  expect(left.registrar.providers.size).toBe(0);
  expect(right.registrar.providers.size).toBe(1);
  if (b.success) await b.data.cleanup();
});

test("partial initialization hands async cleanup ownership to host without implementing a coordinator", async () => {
  const fixture = activation("partial", 3);
  let cleaned = false;
  const factory: PluginFactory = {
    async activate(context) {
      context.resources.own({
        async cleanup() {
          cleaned = true;
          return { success: true, data: undefined };
        },
      });
      return { success: false, error: { code: "initialization-failed" } };
    },
  };
  expect(await factory.activate(fixture.context)).toEqual({ success: false, error: { code: "initialization-failed" } });
  expect(cleaned).toBe(false);
  expect(fixture.resources.acquired.length).toBe(1);
  for (const resource of fixture.resources.acquired) expect(await resource.cleanup()).toEqual({ success: true, data: undefined });
  expect(cleaned).toBe(true);
});

test("load/cancel/registration/policy seams carry operation-specific outcomes", async () => {
  const cancellation = cancellationFake();
  cancellation.cancel();
  expect(
    await loaderFake(factoryFake([]), []).load({ definition: definition(true), extension, host: "cli", binding, cancellation: cancellation.cancellation }),
  ).toEqual({ success: false, error: { code: "cancelled" } });
  const registrar = registrarFake();
  const provider = {
    async invoke() {
      return { success: true, data: null };
    },
  } satisfies import("../../packages/contracts/src/index.js").Provider;
  registrar.port.register({ capabilityId: "c", contractVersion: "1" }, provider);
  expect(registrar.port.register({ capabilityId: "c", contractVersion: "1" }, provider)).toEqual({ success: false, error: { code: "duplicate-provider" } });
  const denied: AdmissionPolicy = {
    async evaluate() {
      return { kind: "deny", code: "expired" };
    },
  };
  const selection = inventory(true).installations[0];
  if (!selection) throw new Error("fixture");
  expect(
    await denied.evaluate({
      context: { authorizationId: "verified" },
      selection,
      definition: definition(true),
      host: "cli",
      extension,
      binding,
    }),
  ).toEqual({ kind: "deny", code: "expired" });
});

test("neutral cancellation subscription/disposable, controlled clock and typed observation seams", () => {
  const cancellation = cancellationFake();
  let calls = 0;
  const subscription = cancellation.cancellation.onCancel(() => {
    calls++;
  });
  subscription.dispose();
  cancellation.cancel();
  cancellation.cancel();
  expect(calls).toBe(0);
  expect(cancellation.cancellation.cancelled).toBe(true);
  const event = eventFake<number>();
  const listener = event.event((value) => {
    calls += value;
  });
  event.fire(2);
  listener.dispose();
  event.fire(10);
  expect(calls).toBe(2);
  expect(event.size()).toBe(0);
  const clock = clockFake();
  let ticks = 0;
  clock.port.schedule(10, () => {
    ticks++;
  });
  const timer = clock.port.schedule(5, () => {
    ticks++;
  });
  timer.dispose();
  clock.advance(10);
  expect(clock.port.now()).toBe(10);
  expect(ticks).toBe(1);
  const observation = observationFake();
  observation.observer.observe({
    kind: "state-changed",
    snapshot: { state: "declaration-only", generation: activation("data", 3).context.generation },
  });
  observation.sink.write({ level: "warn", code: "restart-required", correlation: "opaque-id" });
  expect(observation.events[0]?.kind).toBe("state-changed");
  expect(observation.diagnostics).toEqual([{ level: "warn", code: "restart-required", correlation: "opaque-id" }]);
});

test.each<ConfigReplacement>([
  { kind: "applied", appliedRevision: "revision-b" },
  { kind: "restart-required" },
  { kind: "failed", code: "replacement-failed" },
])("configuration replacement is explicit, never silently advances provenance: %p", async (outcome) => {
  const instance = {
    async cleanup() {
      return { success: true, data: undefined };
    },
    async replaceConfiguration() {
      return outcome;
    },
  } satisfies import("../../packages/contracts/src/index.js").ActivatedInstance;
  expect(await instance.replaceConfiguration()).toEqual(outcome);
});
