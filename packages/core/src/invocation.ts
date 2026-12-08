import type { Cancellation, Clock, InvocationContext, InvocationFailure, JsonValue, Provider, Result } from "@pylons/contracts";
import { bounded } from "./boundary.js";
import { CancellationSource } from "./cancellation.js";

function failure(code: InvocationFailure["code"]): Result<never, InvocationFailure> {
  return { success: false, error: { code } };
}

export interface InvocationGuard {
  readonly caller: Cancellation;
  readonly cancellations: readonly Cancellation[];
  readonly providerTimeout: number | undefined;
  check(cancellation: Cancellation, entering?: true): "unavailable" | "cancelled" | undefined;
  admit(cancellation: Cancellation): Promise<boolean> | false;
  readonly provider: Provider | undefined;
}

export async function guardedInvoke(
  clock: Clock,
  input: JsonValue,
  request: InvocationContext,
  guard: InvocationGuard,
): Promise<Result<JsonValue, InvocationFailure>> {
  const cancellation = new CancellationSource([guard.caller, ...guard.cancellations]);
  try {
    return await invoke(clock, input, request, guard, cancellation);
  } finally {
    cancellation.dispose();
  }
}

async function invoke(
  clock: Clock,
  input: JsonValue,
  request: InvocationContext,
  guard: InvocationGuard,
  cancellation: CancellationSource,
): Promise<Result<JsonValue, InvocationFailure>> {
  if (cancellation.cancelled) return failure("cancelled");
  const admitted = await guard.admit(cancellation);
  const unavailable = guard.check(cancellation);
  if (unavailable) return failure(unavailable);
  if (!admitted) return failure("unavailable");
  const { hostContext } = request;
  const context = Object.freeze(hostContext === undefined ? { cancellation } : { cancellation, hostContext });
  const result = await bounded(
    () => {
      // Scheduling and plugin method lookup can reenter before the actual call.
      const before = guard.check(cancellation, true);
      if (before) return Promise.resolve(failure(before));
      const provider = guard.provider;
      const method = provider?.invoke;
      const after = guard.check(cancellation, true);
      if (after || !method) return Promise.resolve(failure(after ?? "unavailable"));
      return Reflect.apply(method, provider, [input, context]);
    },
    clock,
    guard.providerTimeout,
    cancellation,
    () => cancellation.cancel(),
  );
  // Unsubscribing caller cancellation can also run host code.
  cancellation.dispose();
  if (result.kind === "timeout") return failure("provider-failed");
  const invalid = guard.check(cancellation);
  if (invalid) return failure(invalid);
  if (result.kind !== "value") return failure("provider-failed");
  return result.value;
}
