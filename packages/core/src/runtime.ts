import type { Cancellation, Capability, InvocationContext, JsonValue } from "@pylons/contracts";
import { ApplyController } from "./apply.js";
import { Coordinator, type Fence } from "./coordinator.js";
import { Generation } from "./generation.js";
import { guardedInvoke, type InvocationTrace } from "./invocation.js";
import { createObservation } from "./observation.js";
import type { HostCapability, Runtime, RuntimeLifecycle, RuntimeOptions, RuntimeServices } from "./types.js";

export class RuntimeConfigurationError extends Error {
  override readonly name = "RuntimeConfigurationError";
  constructor() {
    super("Invalid runtime configuration");
  }
}

export function validateServices(options: RuntimeServices): void {
  const names: readonly (keyof RuntimeServices["bounds"])[] = ["policy", "load", "activation", "replacement", "cleanup"];
  if (!options.bounds || names.some((key) => !Number.isFinite(options.bounds[key]) || options.bounds[key] <= 0)) throw new RuntimeConfigurationError();
  if (
    !options.loader ||
    !options.clock ||
    !options.observer ||
    !options.diagnostics ||
    !options.securityStartupCapabilities ||
    !options.hostCapabilities ||
    !options.versionOwnership
  )
    throw new RuntimeConfigurationError();
}

export function createRuntime(input: RuntimeOptions): Runtime {
  return prepareRuntime(input).runtime;
}

export function createDiagnosticRuntime(input: RuntimeOptions) {
  const { runtime, coordinator, providerTimeout } = prepareRuntime(input);
  return {
    runtime,
    async invoke(capability: Capability, value: JsonValue, context: InvocationContext) {
      const trace: InvocationTrace = { reason: undefined };
      const result = await invoke(coordinator, capability, value, context, providerTimeout, trace);
      return { result, reason: trace.reason };
    },
  };
}

function prepareRuntime(input: RuntimeOptions) {
  validateServices(input);
  if (!input.policy || !Number.isFinite(input.bounds.invocation) || input.bounds.invocation <= 0) throw new RuntimeConfigurationError();
  const providerTimeout = input.bounds.invocation;
  const { lifecycle, options, coordinator, observation } = assembleRuntime(input, () => controller.fence(), providerTimeout);
  const controller: ApplyController = new ApplyController(options, coordinator, observation);
  const runtime: Runtime = { ...lifecycle, apply: (plan) => controller.apply(plan) };
  return { runtime, coordinator, providerTimeout };
}

export function assembleRuntime<T extends RuntimeServices>(input: T, fence: Fence, providerTimeout?: number, deferCleanup = false) {
  const options = snapshotOptions(input);
  const observation = createObservation(options);
  const coordinator = new Coordinator(options, observation);
  const lifecycle: RuntimeLifecycle = {
    onState: observation.event,
    revoke: () => coordinator.revoke(fence, deferCleanup),
    metadata: () => metadata(coordinator, options),
    startup: () => coordinator.startup(),
    demand: (capability, cancellation) => demand(coordinator, capability, cancellation),
    invoke: (capability, input, context) => invoke(coordinator, capability, input, context, providerTimeout),
    snapshots: () => coordinator.snapshots(),
    shutdown: ownShutdown(coordinator, fence, observation, deferCleanup),
  };
  return { lifecycle, options, coordinator, observation };
}

function ownShutdown(
  coordinator: Coordinator,
  fence: Fence,
  observation: ReturnType<typeof createObservation>,
  deferCleanup: boolean,
): RuntimeLifecycle["shutdown"] {
  return () => {
    const alreadyClosed = coordinator.closed;
    const cleanup = coordinator.shutdown(fence, deferCleanup);
    if (!alreadyClosed) void cleanup.then(() => observation.dispose());
    return cleanup;
  };
}

function snapshotOptions<T extends RuntimeServices>(options: T): T {
  return Object.freeze({
    ...options,
    context: Object.freeze({ authorizationId: options.context.authorizationId }),
    bounds: Object.freeze({ ...options.bounds }),
    supportedContributionKinds: Object.freeze([...options.supportedContributionKinds]),
    securityStartupCapabilities: Object.freeze(options.securityStartupCapabilities.map((capability) => Object.freeze({ ...capability }))),
    hostCapabilities: Object.freeze(options.hostCapabilities.map(registerHostCapability)),
  });
}

function registerHostCapability(port: HostCapability): HostCapability {
  const { capabilityId, contractVersion } = port.capability;
  const provider = port.provider;
  // Capture property lookups now, but keep the original receivers and query live state.
  return Object.freeze({
    capability: Object.freeze({ capabilityId, contractVersion }),
    provider: Object.freeze({ invoke: provider.invoke.bind(provider) }),
    isReady: port.isReady.bind(port),
  });
}

function metadata(coordinator: Coordinator, options: RuntimeServices) {
  if (!coordinator.admissionCurrent(coordinator.admission)) return [];
  const seen = new Set<string>();
  return [...coordinator.generations.values()]
    .filter((generation) => {
      const id = generation.selection.definition.identity.pluginId;
      if (generation.closed || !generation.selection.eligible || !coordinator.current(generation) || seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .map((generation) => ({
      pluginId: generation.selection.definition.identity.pluginId,
      definitionVersion: generation.selection.definition.identity.definitionVersion,
      contributions: generation.selection.definition.contributions.filter((entry) => options.supportedContributionKinds.includes(entry.kind)),
    }));
}

function unavailable(): Awaited<ReturnType<RuntimeLifecycle["demand"]>> {
  return { success: false, error: { code: "unavailable" } };
}

async function demand(coordinator: Coordinator, requested: Capability, cancellation: Cancellation): ReturnType<RuntimeLifecycle["demand"]> {
  if (coordinator.closed) return { success: false, error: { code: "closed" } };
  const admission = coordinator.admission;
  const cancelled = cancellation.cancelled;
  if (admission !== coordinator.admission) return unavailable();
  if (cancelled) return { success: false, error: { code: "cancelled" } };
  const { capabilityId, contractVersion } = requested;
  const capability = { capabilityId, contractVersion };
  const generation = coordinator.resolve(capability);
  if (!coordinator.admissionCurrent(admission)) return unavailable();
  if (generation) {
    const result = await generation.demand(cancellation);
    // A settled lease cancellation can itself trigger abandonment and terminal observers.
    if (!result.success) return result;
    if (!coordinator.admissionCurrent(admission)) return unavailable();
  }
  const readiness = coordinator.readiness(admission);
  const owner = readiness.target(capability)?.owner;
  const callerCancelled = cancellation.cancelled;
  if (!coordinator.admissionCurrent(admission)) return unavailable();
  if (callerCancelled) return { success: false, error: { code: "cancelled" } };
  if (!owner || (generation ? owner !== generation : owner instanceof Generation) || !readiness.valid()) return unavailable();
  return { success: true, data: undefined };
}

function dispatchTarget(coordinator: Coordinator, admission: Cancellation, capability: Capability) {
  const readiness = coordinator.readiness(admission);
  const target = readiness.target(capability);
  return readiness.valid() ? target : undefined;
}

async function invoke(
  coordinator: Coordinator,
  { capabilityId, contractVersion }: Capability,
  input: JsonValue,
  context: InvocationContext,
  providerTimeout: number | undefined,
  trace?: InvocationTrace,
): ReturnType<RuntimeLifecycle["invoke"]> {
  const capability: Capability = { capabilityId, contractVersion };
  const admission = coordinator.admission;
  const caller = context.cancellation;
  const target = caller.cancelled ? undefined : dispatchTarget(coordinator, admission, capability);
  const generation = target?.owner instanceof Generation ? target.owner : undefined;
  const current = () => coordinator.admissionCurrent(admission);
  const result = await guardedInvoke(coordinator.options.clock, input, context, {
    trace,
    caller,
    cancellations: generation ? [coordinator.lifetime, admission, generation.lifetime] : [coordinator.lifetime, admission],
    check(cancellation, entering) {
      const cancelled = () => cancellation.cancelled || caller.cancelled;
      // At entry, sample live readiness after the caller callback. Otherwise an
      // already-failed readiness sample takes precedence over caller cancellation.
      const entryCancelled = entering && cancelled();
      const readiness = coordinator.readiness(admission);
      const ready = !!target && coordinator.securityReady(readiness) && !!readiness.target(capability, target);
      if (!entering && (!ready || !readiness.valid())) return "unavailable";
      const wasCancelled = entering ? entryCancelled : cancelled();
      if (wasCancelled || cancellation.cancelled) return current() ? "cancelled" : "unavailable";
      if (!ready || !readiness.valid()) return "unavailable";
    },
    admit: (cancellation) => !!target && current() && coordinator.admit(target, cancellation),
    provider: target?.provider,
    providerTimeout,
  });
  return !result.success || current() ? result : { success: false, error: { code: "unavailable" } };
}
