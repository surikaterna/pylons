import type { Cancellation, Clock, InvocationContext, InvocationFailure, JsonValue, Provider, Result } from "@pylons/contracts";
import { bounded } from "./boundary.js";
import { CancellationSource } from "./cancellation.js";

function failure(code: InvocationFailure["code"]): Result<never, InvocationFailure> {
  return { success: false, error: { code } };
}

export interface InvocationGuard {
  readonly cancellations: readonly Cancellation[];
  readonly providerTimeout: number | undefined;
  ready(): boolean;
  admit(cancellation: Cancellation): Promise<boolean> | false;
  readonly provider: Provider | undefined;
}

export async function guardedInvoke(
  clock: Clock,
  input: JsonValue,
  request: InvocationContext,
  guard: InvocationGuard,
): Promise<Result<JsonValue, InvocationFailure>> {
  const cancellation = new CancellationSource([request.cancellation, ...guard.cancellations]);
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
  if (!guard.ready()) return failure("unavailable");
  if (cancellation.cancelled) return failure("cancelled");
  if (!admitted) return failure("unavailable");
  const { hostContext } = request;
  const context = Object.freeze(hostContext === undefined ? { cancellation } : { cancellation, hostContext });
  const result = await bounded(
    () => {
      // Scheduling can run host code; validate the bound target at provider entry.
      const ready = guard.ready();
      if (cancellation.cancelled) return Promise.resolve(failure("cancelled"));
      return ready && guard.provider ? guard.provider.invoke(input, context) : Promise.resolve(failure("unavailable"));
    },
    clock,
    guard.providerTimeout,
    cancellation,
    () => cancellation.cancel(),
  );
  // Unsubscribing caller cancellation can also run host code.
  cancellation.dispose();
  if (result.kind === "timeout") return failure("provider-failed");
  if (!guard.ready()) return failure("unavailable");
  if (cancellation.cancelled || request.cancellation.cancelled) return failure("cancelled");
  if (result.kind !== "value") return failure("provider-failed");
  return result.value;
}
