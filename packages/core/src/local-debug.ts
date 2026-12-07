import type { Cancellation, Disposable, Result } from "@pylons/contracts";
import { CancellationSource, disposeSafely } from "./cancellation.js";
import type { Candidate, SelectionRequest } from "./candidate.js";
import { constructLocalPlan, type LocalFramePlan } from "./local-plan.js";
import { applyCandidate } from "./reconciliation.js";
import { assembleRuntime, RuntimeConfigurationError, validateServices } from "./runtime.js";
import type { CoreFailure, RuntimeLifecycle, RuntimeOptions, RuntimeServices } from "./types.js";

export type { LocalFramePlan } from "./local-plan.js";

export interface LocalDebugOptions extends RuntimeServices {
  readonly plan: LocalFramePlan;
  readonly lifetime: Cancellation;
  readonly bounds: RuntimeServices["bounds"] & { readonly invocation?: never };
  readonly policy: {
    evaluate(request: SelectionRequest & { readonly lifetime: Cancellation }): ReturnType<RuntimeOptions["policy"]["evaluate"]>;
  };
}

export interface LocalDebugRuntime extends RuntimeLifecycle {
  /** Receipt for the fixed plan; activation still requires startup or demand. */
  readonly prepared: Promise<Result<undefined, CoreFailure>>;
}

export function createLocalDebugRuntime(options: LocalDebugOptions): LocalDebugRuntime {
  validateServices(options);
  if ("invocation" in options.bounds || !options.lifetime || !options.policy) throw new RuntimeConfigurationError();
  const { policy, lifetime } = options;
  const signal = new CancellationSource();
  const candidate: Candidate = {
    data: constructLocalPlan(options.plan),
    evaluate: (request) => policy.evaluate({ ...request, lifetime: signal }),
  };
  const { lifecycle, coordinator, observation } = assembleRuntime(options, () => () => signal.cancel(), undefined, true);
  const shutdown = ownFrame(lifecycle, lifetime);
  // Return the closeable handle before policy can enter, with the lifetime fence already installed.
  const prepared = Promise.resolve().then(() => applyCandidate(candidate, coordinator, observation, signal));
  return { ...lifecycle, shutdown, prepared };
}

function ownFrame(runtime: RuntimeLifecycle, lifetime: Cancellation): RuntimeLifecycle["shutdown"] {
  let subscription: Disposable | undefined;
  let closing: ReturnType<RuntimeLifecycle["shutdown"]> | undefined;
  function detach(): void {
    const handle = subscription;
    subscription = undefined;
    disposeSafely(handle);
  }
  function shutdown(): ReturnType<RuntimeLifecycle["shutdown"]> {
    if (closing) return closing;
    // Revocation calls observers synchronously; reentrant shutdown must join the same cleanup.
    let cleanup: ReturnType<RuntimeLifecycle["shutdown"]>;
    closing = Promise.resolve().then(() => cleanup);
    cleanup = runtime.shutdown();
    detach();
    return closing;
  }
  if (!lifetime.cancelled) subscription = lifetime.onCancel(() => void shutdown());
  // Cancellation may have run before registration returned its handle.
  if (closing) detach();
  else if (lifetime.cancelled) void shutdown();
  return shutdown;
}
