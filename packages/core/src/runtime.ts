import type { Cancellation, Capability, InvocationContext, JsonValue } from "@pylons/contracts";
import { Coordinator } from "./coordinator.js";
import { guardedInvoke } from "./invocation.js";
import { createObservation } from "./observation.js";
import { RefreshController } from "./refresh.js";
import type { Runtime, RuntimeOptions, RuntimeServices } from "./types.js";

interface Refresh {
  refresh: Runtime["refresh"];
  fence(): () => void;
  close(): void;
}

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
  if (!input.source || !input.policy || ![input.bounds.source, input.bounds.invocation].every((value) => Number.isFinite(value) && value > 0))
    throw new RuntimeConfigurationError();
  return assembleRuntime(input, (...args) => new RefreshController(...args), input.bounds.invocation);
}

export function assembleRuntime<T extends RuntimeServices>(
  input: T,
  createRefresh: (options: T, coordinator: Coordinator, observation: ReturnType<typeof createObservation>, revoke: Runtime["revoke"]) => Refresh,
  providerTimeout?: number,
  deferCleanup = false,
): Runtime {
  const options = snapshotOptions(input);
  const observation = createObservation(options);
  const coordinator = new Coordinator(options, observation);
  const revoke: Runtime["revoke"] = () => coordinator.revoke(() => refresh.fence(), deferCleanup);
  const refresh = createRefresh(options, coordinator, observation, revoke);
  return {
    onState: observation.event,
    refresh: () => refresh.refresh(),
    revoke,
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
    shutdown: ownShutdown(coordinator, refresh, observation, deferCleanup),
  };
}

function ownShutdown(
  coordinator: Coordinator,
  refresh: Refresh,
  observation: ReturnType<typeof createObservation>,
  deferCleanup: boolean,
): Runtime["shutdown"] {
  let closing: ReturnType<Runtime["shutdown"]> | undefined;
  return () => {
    if (closing) return closing;
    const cleanup = coordinator.shutdown(() => refresh.fence(), deferCleanup);
    if (!closing) {
      closing = cleanup;
      refresh.close();
      void cleanup.then(() => observation.dispose());
    }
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
    hostCapabilities: Object.freeze([...options.hostCapabilities]),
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

async function demand(coordinator: Coordinator, capability: Capability, cancellation: Cancellation): ReturnType<Runtime["demand"]> {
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
  capability: Capability,
  input: JsonValue,
  context: InvocationContext,
  providerTimeout: number | undefined,
): ReturnType<Runtime["invoke"]> {
  const admission = coordinator.admission;
  const generation = coordinator.resolve(capability);
  const current = () => coordinator.admissionCurrent(admission);
  const result = await guardedInvoke(options.clock, input, context, {
    cancellations: generation ? [coordinator.lifetime, admission, generation.lifetime] : [coordinator.lifetime, admission],
    ready: () => current() && coordinator.securityReady() && coordinator.providerReady(capability) && (!generation || generation.ready()) && current(),
    admit: (cancellation) => current() && coordinator.admit(capability, cancellation),
    provider: () => {
      if (!current() || !coordinator.securityReady() || (generation && !generation.ready())) return undefined;
      const provider = coordinator.provider(capability);
      return current() ? provider : undefined;
    },
    providerTimeout,
  });
  return !result.success || current() ? result : { success: false, error: { code: "unavailable" } };
}
