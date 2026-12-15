import {
  type Cancellation,
  type Capability,
  type Clock,
  type Disposable,
  type Host,
  type InvocationFailure,
  type JsonValue,
  type Provider,
  parseResolvedPlan,
  type Result,
} from "@pylons/contracts";
import { CancellationSource, disposeSafely } from "./cancellation.js";
import { hostCleanup } from "./host-cleanup.js";
import { validTimerDelay } from "./host-clock.js";
import { createDiagnosticRuntime, RuntimeConfigurationError } from "./runtime.js";
import { createVersionOwnership } from "./versionownership.js";

export { createClock } from "./host-clock.js";

export interface HostRuntimeOptions {
  readonly capability: Capability;
  readonly host: Host;
  readonly authorizationId: string;
  readonly provider: Provider;
  authorized(): boolean;
  isReady(): boolean;
  /** A live, monotonic cancellation flag, visible before listener delivery. Reentrant callbacks must terminate. */
  readonly lifetime: Cancellation;
  readonly clock: Clock;
  readonly invocationMs: number;
  readonly cleanupMs: number;
}

export type HostInvocationFailure =
  | { readonly code: Exclude<InvocationFailure["code"], "provider-failed"> }
  | { readonly code: "provider-failed"; readonly reason?: "timeout" | "exception" };

export interface HostRuntime {
  invoke(input: JsonValue): Promise<Result<JsonValue, HostInvocationFailure>>;
  dispose(): Promise<Result<undefined, { readonly code: "cleanup-failed" | "cleanup-timeout" }>>;
}

function emptyPlan(authorizationId: string) {
  const revision = "host-v1";
  const plan = parseResolvedPlan({
    schemaVersion: 3,
    inventory: { schemaVersion: 3, revision, installations: [] },
    definitions: [],
    configs: [],
    provenance: { sourceId: "host", revision, authorizationId },
  });
  if (!plan.success) throw new RuntimeConfigurationError();
  return plan.data;
}

async function deny(): Promise<never> {
  throw new RuntimeConfigurationError();
}

function watch(lifetime: Cancellation, stop: () => void, closed: () => boolean): Disposable | undefined {
  let handle: Disposable | undefined;
  try {
    if (!lifetime.cancelled) handle = lifetime.onCancel(stop);
    if (!handle || lifetime.cancelled) stop();
  } catch {
    stop();
  }
  if (!closed()) return handle;
  disposeSafely(handle);
}

function lifetimeGuard(lifetime: Cancellation, session?: { closed(): boolean; stop(): void }) {
  return () => {
    if (session?.closed()) return false;
    try {
      if (lifetime.cancelled === false) return !session?.closed();
    } catch {
      // An unreadable lifetime cannot establish authority.
    }
    session?.stop();
    return false;
  };
}

function readiness(options: Pick<HostRuntimeOptions, "authorized" | "isReady">, live: () => boolean) {
  const authorized = options.authorized.bind(options);
  const ready = options.isReady.bind(options);
  return () => {
    try {
      return live() && authorized() === true && live() && ready() === true && live();
    } catch {
      return false;
    }
  };
}

type DiagnosticRuntime = ReturnType<typeof createDiagnosticRuntime>;

function outcome({ result, reason }: Awaited<ReturnType<DiagnosticRuntime["invoke"]>>): Result<JsonValue, HostInvocationFailure> {
  if (result.success) return { success: true, data: result.data };
  const { code } = result.error;
  if (code === "provider-failed" && reason) return { success: false, error: { code, reason } };
  return { success: false, error: { code } };
}

function facade(
  core: DiagnosticRuntime,
  plan: ReturnType<typeof emptyPlan>,
  capability: Capability,
  cancellation: Cancellation,
  isReady: () => boolean,
  dispose: HostRuntime["dispose"],
): HostRuntime {
  let preparation: ReturnType<typeof core.runtime.apply> | undefined;
  async function invoke(input: JsonValue): ReturnType<HostRuntime["invoke"]> {
    const unavailable: Result<never, HostInvocationFailure> = { success: false, error: { code: "unavailable" } };
    try {
      if (!isReady()) return unavailable;
      preparation ??= core.runtime.apply(plan);
      if (!(await preparation).success || !isReady()) return unavailable;
      const diagnostic = await core.invoke(capability, input, { cancellation });
      const result = outcome(diagnostic);
      // The timer wins before notifying cancellation listeners that may close the host.
      return isReady() || diagnostic.reason === "timeout" ? result : unavailable;
    } catch {
      return unavailable;
    }
  }
  return Object.freeze({ invoke, dispose });
}

function invocationClock(clock: Clock, live: () => boolean): Clock {
  return {
    now: () => clock.now(),
    schedule(delay, callback) {
      let armed = true;
      function fire() {
        // Consume before reading host code. Abort may already be visible during another listener's turn.
        if (!armed) return;
        armed = false;
        if (live()) callback();
      }
      try {
        const timer = clock.schedule(delay, fire);
        return {
          dispose() {
            armed = false;
            timer.dispose();
          },
        };
      } catch (error) {
        armed = false;
        throw error;
      }
    },
  };
}

export function createHostRuntime(options: HostRuntimeOptions): HostRuntime {
  const { authorizationId, host, provider, lifetime, invocationMs, cleanupMs, clock } = options;
  if (!validTimerDelay(invocationMs) || !validTimerDelay(cleanupMs)) throw new RuntimeConfigurationError();
  const plan = emptyPlan(authorizationId);
  const { capabilityId, contractVersion } = options.capability;
  const capability = { capabilityId, contractVersion };
  const cancellation = new CancellationSource();
  let subscription: Disposable | undefined;
  const stop = () => {
    void cleanup.dispose();
  };
  const live = lifetimeGuard(lifetime, { closed: () => cleanup.closed(), stop });
  const isReady = readiness(options, live);
  const core = createDiagnosticRuntime({
    context: { authorizationId },
    host,
    hostContractVersion: "1.0.0",
    versionOwnership: createVersionOwnership(),
    policy: { evaluate: deny },
    loader: { load: deny },
    supportedContributionKinds: [],
    securityStartupCapabilities: [],
    diagnostics: { write: () => {} },
    observer: { observe: () => {} },
    clock: invocationClock(clock, live),
    bounds: { policy: 250, load: 250, activation: 250, invocation: invocationMs, replacement: 250, cleanup: 250 },
    hostCapabilities: [{ capability, provider, isReady }],
  });
  const cleanup = hostCleanup(core.runtime, clock, cleanupMs, () => {
    cancellation.cancel();
    disposeSafely(subscription);
    subscription = undefined;
  });
  subscription = watch(lifetime, stop, cleanup.closed);
  return facade(core, plan, capability, cancellation, isReady, cleanup.dispose);
}

type MethodOptions = Omit<HostRuntimeOptions, "provider"> & { method(): Promise<void> };

/** Runs once. The caller still owns the final publication decision. */
export async function invokeHostMethod(options: MethodOptions): Promise<{
  readonly result: Result<null, HostInvocationFailure>;
  readonly cleanup: Awaited<ReturnType<HostRuntime["dispose"]>>;
}> {
  const { capability, authorizationId, host, lifetime, clock, invocationMs, cleanupMs } = options;
  const authorized = options.authorized.bind(options);
  const isReady = options.isReady.bind(options);
  const method = options.method.bind(options);
  const predicates = { authorized, isReady };
  const current = readiness(predicates, lifetimeGuard(lifetime));
  const runtime = createHostRuntime({
    capability,
    authorizationId,
    host,
    lifetime,
    clock,
    invocationMs,
    cleanupMs,
    ...predicates,
    provider: {
      async invoke() {
        await method();
        return { success: true, data: null };
      },
    },
  });
  let invocation: Awaited<ReturnType<HostRuntime["invoke"]>>;
  let cleanup: Awaited<ReturnType<HostRuntime["dispose"]>>;
  try {
    invocation = await runtime.invoke(null);
  } finally {
    cleanup = await runtime.dispose();
  }
  if (!invocation.success) return { result: invocation, cleanup };
  if (!current()) return { result: { success: false, error: { code: "unavailable" } }, cleanup };
  return { result: { success: true, data: null }, cleanup };
}
