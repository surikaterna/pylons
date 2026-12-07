import type { Cancellation, Capability, InvocationContext, JsonValue } from "@pylons/contracts";
import { ApplyController } from "./apply.js";
import { Coordinator, type Fence } from "./coordinator.js";
import { Generation } from "./generation.js";
import { guardedInvoke } from "./invocation.js";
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
  validateServices(input);
  if (!input.policy || !Number.isFinite(input.bounds.invocation) || input.bounds.invocation <= 0) throw new RuntimeConfigurationError();
  const { lifecycle, options, coordinator, observation } = assembleRuntime(input, () => controller.fence(), input.bounds.invocation);
  const controller: ApplyController = new ApplyController(options, coordinator, observation);
  return { ...lifecycle, apply: (plan) => controller.apply(plan) };
}

export function assembleRuntime<T extends RuntimeServices>(input: T, fence: Fence, providerTimeout?: number, deferCleanup = false) {
  const options = snapshotOptions(input);
  const observation = createObservation(options);
  const coordinator = new Coordinator(options, observation);
  const lifecycle: RuntimeLifecycle = {
    onState: observation.event,
    revoke: () => coordinator.revoke(fence, deferCleanup),
    metadata: () => metadata(coordinator, options),
    startup: async () => {
      const admission = coordinator.admission;
      return (await coordinator.startup()) && coordinator.admissionCurrent(admission)
        ? { success: true, data: undefined }
        : { success: false, error: { code: "blocked" } };
    },
    demand: (capability, cancellation) => demand(coordinator, capability, cancellation),
    invoke: (capability, input, context) => invoke(coordinator, options, capability, input, context, providerTimeout),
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

async function demand(coordinator: Coordinator, capability: Capability, cancellation: Cancellation): ReturnType<RuntimeLifecycle["demand"]> {
  if (coordinator.closed) return { success: false, error: { code: "closed" } };
  if (cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
  const admission = coordinator.admission;
  const generation = coordinator.resolve(capability);
  if (!generation && coordinator.providerReady(capability) && coordinator.admissionCurrent(admission)) return { success: true, data: undefined };
  if (!generation || !coordinator.admissionCurrent(admission)) return { success: false, error: { code: "unavailable" } };
  const result = await generation.demand(cancellation);
  if (!result.success || coordinator.admissionCurrent(admission)) return result;
  return { success: false, error: { code: "unavailable" } };
}

async function invoke(
  coordinator: Coordinator,
  options: RuntimeServices,
  { capabilityId, contractVersion }: Capability,
  input: JsonValue,
  context: InvocationContext,
  providerTimeout: number | undefined,
): ReturnType<RuntimeLifecycle["invoke"]> {
  const capability: Capability = { capabilityId, contractVersion };
  const admission = coordinator.admission;
  const target = context.cancellation.cancelled ? undefined : coordinator.target(capability);
  const generation = target?.owner instanceof Generation ? target.owner : undefined;
  const current = () => coordinator.admissionCurrent(admission);
  // Host readiness is sampled, not atomic or observable between checks (including loss followed by regain).
  const ready = () => !!target && current() && coordinator.securityReady() && !!coordinator.target(capability, target) && current();
  const result = await guardedInvoke(options.clock, input, context, {
    cancellations: generation ? [coordinator.lifetime, admission, generation.lifetime] : [coordinator.lifetime, admission],
    ready,
    admit: (cancellation) => !!target && current() && coordinator.admit(target, cancellation),
    provider: target?.provider,
    providerTimeout,
  });
  return !result.success || current() ? result : { success: false, error: { code: "unavailable" } };
}
