import type {
  ActivatedInstance,
  ActivationContext,
  ActivationFailure,
  AdmissionDecision,
  AdmissionRequest,
  Cancellation,
  Capability,
  Clock,
  ConfigReplacement,
  Dependency,
  Diagnostic,
  Extension,
  InvocationContext,
  JsonValue,
  LifecycleEvent,
  ParsedResolvedPlan,
  PluginFactory,
  ResolvedPlan,
  Result,
} from "@pylons/contracts";
import { parseResolvedPlan } from "@pylons/contracts";
import { CancellationSource } from "../src/cancellation.js";
import { createRuntime } from "../src/runtime.js";
import type { RuntimeOptions } from "../src/types.js";
import { createVersionOwnership } from "../src/versionownership.js";

export function deferred<T>() {
  let complete: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    complete = resolve;
  });
  return {
    promise,
    resolve(value: T): void {
      if (!complete) throw new Error("uninitialized-deferred");
      complete(value);
    },
  };
}

export class TestClock implements Clock {
  time = 0;
  private readonly timers = new Set<{ readonly due: number; readonly callback: () => void }>();
  now(): number {
    return this.time;
  }
  schedule(delay: number, callback: () => void) {
    const timer = { due: this.time + delay, callback };
    this.timers.add(timer);
    return {
      dispose: () => {
        this.timers.delete(timer);
      },
    };
  }
  advance(amount: number): void {
    this.time += amount;
    for (const timer of [...this.timers]) {
      if (timer.due > this.time) continue;
      this.timers.delete(timer);
      timer.callback();
    }
  }
  get pending(): number {
    return this.timers.size;
  }
}

export const capability: Capability = { capabilityId: "validation", contractVersion: "opaque" };
export const signal = () => new CancellationSource();

export function extension(id = "entry", dependencies: readonly Dependency[] = [], provides: readonly Capability[] = [capability]): Extension {
  return {
    id,
    artifactKey: id,
    hosts: ["server", "browser", "cli"],
    hostContractVersion: "opaque",
    provides,
    activation: { kind: "demand-capability", capability },
    dependencies,
  };
}

export interface PluginFixture {
  readonly id: string;
  readonly entries?: readonly Extension[];
  readonly dependencies?: readonly Dependency[];
  readonly enabled?: boolean;
  readonly value?: number;
  readonly values?: JsonValue;
  readonly locator?: string;
  readonly version?: string;
}

export function plan(
  plugins: readonly PluginFixture[] = [{ id: "base", entries: [extension()] }],
  revision = "r1",
  authorizationId = "verified",
): ParsedResolvedPlan {
  const definitions = plugins.map((plugin) => ({
    schemaVersion: 1,
    identity: { pluginId: plugin.id, name: plugin.id, definitionVersion: plugin.version ?? "v1" },
    contributions: [],
    extensions: plugin.entries ?? [],
    dependencies: plugin.dependencies ?? [],
  }));
  const installations = plugins.map((plugin) => ({
    definition: { pluginId: plugin.id, definitionVersion: plugin.version ?? "v1" },
    enabled: plugin.enabled ?? true,
    selectedExtensions: (plugin.entries ?? []).map((entry) => entry.id),
    operatorBindings: (plugin.entries ?? []).map((entry) => binding(entry, plugin.locator)),
  }));
  const result = parseResolvedPlan({
    schemaVersion: 3,
    inventory: { schemaVersion: 3, revision, installations },
    definitions,
    configs: installations.map((entry, index) => ({
      schemaVersion: 2,
      revision,
      definition: entry.definition,
      values: plugins[index]?.values ?? { minimum: plugins[index]?.value ?? 3 },
    })),
    provenance: { sourceId: "fixture", revision, authorizationId },
  });
  if (!result.success) throw new Error("invalid-fixture");
  return result.data;
}

function binding(entry: Extension, locator = "https://fixture.invalid/artifact") {
  return {
    extensionId: entry.id,
    artifactKey: entry.artifactKey,
    artifactVersion: "artifact",
    locator,
    integrity: { algorithm: "sha256", digest: "a".repeat(64) },
    loaderId: "fixture",
  };
}

export function request(label = "default", cancellation: Cancellation = signal()): InvocationContext {
  return { hostContext: label, cancellation };
}

export interface Hooks {
  activate?(context: ActivationContext): Promise<Result<ActivatedInstance, ActivationFailure>>;
  replace?(revision: string): Promise<ConfigReplacement>;
  policy?(request: AdmissionRequest): Promise<AdmissionDecision>;
}

export function harness(initial = plan(), hooks: Hooks = {}, overrides: Partial<RuntimeOptions> = {}) {
  const { options, ...fixture } = runtimeFixture(initial, hooks, overrides);
  return { ...fixture, runtime: createRuntime(options) };
}

export function runtimeFixture(initial = plan(), hooks: Hooks = {}, overrides: Partial<RuntimeOptions> = {}) {
  const clock = new TestClock();
  const state = { loads: 0, activations: 0, cleanups: 0, calls: 0 };
  const events: LifecycleEvent[] = [];
  const diagnostics: Diagnostic[] = [];
  const factory = fixtureFactory(initial, hooks, state);
  const options = fixtureOptions(initial, hooks, state, factory, clock, events, diagnostics);
  return {
    options: { ...options, ...overrides },
    clock,
    events,
    diagnostics,
    counts: () => ({ loads: state.loads, activations: state.activations, cleanups: state.cleanups, calls: state.calls }),
  };
}

interface FixtureState {
  loads: number;
  activations: number;
  cleanups: number;
  calls: number;
}

function fixtureFactory(initial: ResolvedPlan, hooks: Hooks, state: FixtureState): PluginFactory {
  return {
    async activate(context) {
      state.activations++;
      if (hooks.activate) return hooks.activate(context);
      for (const provided of initial.definitions.flatMap((definition) => definition.extensions.flatMap((entry) => entry.provides))) {
        context.providers.register(provided, {
          async invoke(input, invocation) {
            state.calls++;
            return {
              success: true,
              data: {
                input,
                values: context.configuration.values,
                label: typeof invocation.hostContext === "string" ? invocation.hostContext : null,
              },
            };
          },
        });
      }
      return {
        success: true,
        data: {
          async cleanup() {
            state.cleanups++;
            return { success: true, data: undefined };
          },
          ...(hooks.replace ? { replaceConfiguration: async (config) => (hooks.replace ? hooks.replace(config.revision) : { kind: "restart-required" }) } : {}),
        },
      };
    },
  };
}

function fixtureOptions(
  initial: ResolvedPlan,
  hooks: Hooks,
  state: FixtureState,
  factory: PluginFactory,
  clock: TestClock,
  events: LifecycleEvent[],
  diagnostics: Diagnostic[],
): RuntimeOptions {
  return {
    context: { authorizationId: initial.provenance.authorizationId },
    host: "server",
    hostContractVersion: "opaque",
    loader: {
      async load() {
        state.loads++;
        return { success: true, data: factory };
      },
    },
    policy: { evaluate: (request) => (hooks.policy ? hooks.policy(request) : Promise.resolve({ kind: "allow" })) },
    clock,
    observer: {
      observe: (event) => {
        events.push(event);
      },
    },
    diagnostics: {
      write: (diagnostic) => {
        diagnostics.push(diagnostic);
      },
    },
    bounds: { policy: 100, load: 100, activation: 100, invocation: 100, replacement: 100, cleanup: 100 },
    supportedContributionKinds: [],
    securityStartupCapabilities: [],
    hostCapabilities: [],
    versionOwnership: createVersionOwnership(),
  };
}

export async function flush(): Promise<void> {
  for (let index = 0; index < 40; index++) await Promise.resolve();
}

export const pluginDependency = (id: string, required = true): Dependency => ({
  kind: "plugin",
  definition: { pluginId: id, definitionVersion: "v1" },
  required,
});
export const capabilityDependency = (value = capability, required = true): Dependency => ({ kind: "capability", capability: value, required });
