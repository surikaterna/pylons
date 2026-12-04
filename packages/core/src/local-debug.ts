import type { Cancellation, Disposable } from "@pylons/contracts";
import { CancellationSource } from "./cancellation.js";
import type { Candidate, SelectionRequest } from "./candidate.js";
import type { Coordinator } from "./coordinator.js";
import { constructLocalPlan, type LocalFramePlan } from "./local-plan.js";
import type { Observation } from "./observation.js";
import { preparePlan } from "./reconciliation.js";
import { assembleRuntime, RuntimeConfigurationError, validateServices } from "./runtime.js";
import type { Runtime, RuntimeOptions, RuntimeServices } from "./types.js";

export type { LocalFramePlan } from "./local-plan.js";

export interface LocalDebugOptions extends RuntimeServices {
  readonly plan: LocalFramePlan;
  readonly lifetime: Cancellation;
  readonly source?: never;
  readonly bounds: RuntimeServices["bounds"] & { readonly source?: never; readonly invocation?: never };
  readonly policy: {
    evaluate(request: SelectionRequest & { readonly lifetime: Cancellation }): ReturnType<RuntimeOptions["policy"]["evaluate"]>;
  };
}

export function createLocalDebugRuntime(options: LocalDebugOptions): Runtime {
  validateServices(options);
  if ("source" in options || "source" in options.bounds || "invocation" in options.bounds || !options.lifetime || !options.policy)
    throw new RuntimeConfigurationError();
  const { policy, lifetime } = options;
  const signal = new CancellationSource();
  const candidate: Candidate = {
    data: constructLocalPlan(options.plan),
    evaluate: (request) => policy.evaluate({ ...request, lifetime: signal }),
  };
  const runtime = assembleRuntime(
    options,
    (services, coordinator, observation) => localRefresh(candidate, signal, services, coordinator, observation),
    undefined,
    true,
  );
  return ownFrame(runtime, lifetime);
}

function localRefresh(candidate: Candidate, signal: CancellationSource, options: RuntimeServices, coordinator: Coordinator, observation: Observation) {
  let started: ReturnType<Runtime["refresh"]> | undefined;
  async function apply(): ReturnType<Runtime["refresh"]> {
    const prepared = await preparePlan(candidate, options, observation, signal);
    if (signal.cancelled) return { success: false, error: { code: "closed" } };
    if (prepared.kind !== "value") return { success: false, error: { code: prepared.kind === "failed" ? "unavailable" : prepared.kind } };
    const applied = await coordinator.apply(prepared.value, () => !signal.cancelled);
    return applied && !signal.cancelled ? { success: true, data: undefined } : { success: false, error: { code: "closed" } };
  }
  return {
    refresh(): ReturnType<Runtime["refresh"]> {
      if (signal.cancelled) return Promise.resolve({ success: false, error: { code: "closed" } });
      // One local frame is one fixed snapshot; refreshing cannot reinstate it.
      started ??= Promise.resolve().then(() => (signal.cancelled ? { success: false, error: { code: "closed" } } : apply()));
      return started;
    },
    fence: () => () => signal.cancel(),
    close() {},
  };
}

function ownFrame(runtime: Runtime, lifetime: Cancellation): Runtime {
  let subscription: Disposable | undefined;
  let closing: ReturnType<Runtime["shutdown"]> | undefined;
  function shutdown(): ReturnType<Runtime["shutdown"]> {
    if (closing) return closing;
    // Revocation calls observers synchronously; reentrant shutdown must join the same cleanup.
    let cleanup: ReturnType<Runtime["shutdown"]>;
    closing = Promise.resolve().then(() => cleanup);
    cleanup = runtime.shutdown();
    subscription?.dispose();
    subscription = undefined;
    return closing;
  }
  if (lifetime.cancelled) void shutdown();
  else {
    subscription = lifetime.onCancel(() => void shutdown());
    if (closing) subscription?.dispose();
  }
  return { ...runtime, shutdown };
}
