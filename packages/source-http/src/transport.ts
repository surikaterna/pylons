import type { Cancellation, Disposable, ResolvedPlan, Result } from "@pylons/contracts";
import { ReadCancellation, release } from "./cancellation.js";
import type { HttpSourceOptions, MetadataRequest, MetadataResponse, TransportFailure } from "./types.js";
import { failure, isProvenanceId, type ReadFailure, readDeadline, validatePlan, validOptions, withinBytes, withinReadWindow } from "./validation.js";

type TimedPlan = { readonly plan: ResolvedPlan; readonly checkedAt: number; readonly deadline: number };

export class MetadataReader {
  private readonly active = new Map<string, ReadCancellation>();
  constructor(private readonly options: HttpSourceOptions) {}

  read<T, Code extends string>(
    request: MetadataRequest,
    cancellation: Cancellation,
    select: (plan: ResolvedPlan) => T | undefined,
    mapFailure: (code: ReadFailure["code"]) => Code,
  ): Promise<Result<T, { readonly code: Code }>> {
    let upstream: Disposable | undefined;
    const outcome = this.readAndAccept(request, cancellation, select, mapFailure, (stop) => {
      upstream = cancellation.onCancel(stop);
    });
    // Keep cancellation notifications live through the injected clock call.
    // Unsubscribe only once the returned promise is already settled.
    const unsubscribe = () => release(upstream);
    void outcome.then(unsubscribe, unsubscribe);
    return outcome;
  }

  private async readAndAccept<T, Code extends string>(
    request: MetadataRequest,
    cancellation: Cancellation,
    select: (plan: ResolvedPlan) => T | undefined,
    mapFailure: (code: ReadFailure["code"]) => Code,
    watchCaller: (stop: () => void) => void,
  ): Promise<Result<T, { readonly code: Code }>> {
    const own = new ReadCancellation();
    let interrupted = false;
    let key: string | undefined;
    const stop = () => {
      interrupted = true;
      own.cancel();
    };
    const stopped = () => interrupted || (key !== undefined && this.active.get(key) !== own);
    const cancelled = () => stopped() || cancellation.cancelled || stopped();
    const reject = (code: ReadFailure["code"]): Result<never, { readonly code: Code }> => ({ success: false, error: { code: mapFailure(code) } });
    try {
      request = snapshotRequest(request);
      if (!validOptions(this.options) || cancelled()) return reject(cancelled() ? "cancelled" : "unavailable");
      key = JSON.stringify([request.context.authorizationId, request.kind, request.definition?.pluginId, request.definition?.definitionVersion]);
      const previous = this.active.get(key);
      this.active.set(key, own);
      previous?.cancel();
      // Retain ownership through cleanup and selection; either can precede a superseding read.
      const result = await this.run(request, watchCaller, own, stop);
      if (cancelled()) return reject("cancelled");
      if (!result.success) return reject(result.error.code);
      const { plan, checkedAt, deadline } = result.data;
      const data = select(plan);
      if (cancelled()) return reject("cancelled");
      if (data === undefined) return reject("invalid-plan");
      // Linearize acceptance at this sample. Only local state may be read afterward:
      // the injected clock itself can notify cancellation or start a replacement.
      const now = this.options.clock.now();
      if (stopped()) return reject("cancelled");
      if (!withinReadWindow(now, checkedAt, deadline)) return reject("unavailable");
      return { success: true, data };
    } catch {
      return reject(faultCode(cancelled));
    } finally {
      if (key !== undefined && this.active.get(key) === own) this.active.delete(key);
    }
  }

  private async run(
    request: MetadataRequest,
    watchCaller: (stop: () => void) => void,
    own: ReadCancellation,
    stop: () => void,
  ): Promise<Result<TimedPlan, ReadFailure>> {
    let subscription: Disposable | undefined;
    let timer: Disposable | undefined;
    try {
      const stopped = new Promise<Result<never, ReadFailure>>((resolve) => {
        subscription = own.onCancel(() => resolve(failure("cancelled")));
      });
      watchCaller(stop);
      const started = this.options.clock.now();
      if (!Number.isFinite(started)) return failure(own.cancelled ? "cancelled" : "unavailable");
      timer = this.options.clock.schedule(this.options.timeoutMilliseconds, stop);
      return await Promise.race([this.perform(request, own, started), stopped]);
    } catch {
      return failure(own.cancelled ? "cancelled" : "unavailable");
    } finally {
      own.cancel();
      release(subscription);
      release(timer);
    }
  }

  private async perform(request: MetadataRequest, cancellation: Cancellation, started: number): Promise<Result<TimedPlan, ReadFailure>> {
    try {
      if (cancellation.cancelled) return failure("cancelled");
      const { authorizationId } = request.context;
      if (!isProvenanceId(authorizationId)) return failure("unavailable");
      const resolved = this.options.resolveEndpoint(request);
      const endpoint = Object.freeze({ url: resolved.url, headers: Object.freeze({ ...resolved.headers }) });
      if (cancellation.cancelled) return failure("cancelled");
      const permission = await this.options.authorization.authorize(request, endpoint, cancellation);
      if (cancellation.cancelled) return failure("cancelled");
      if (!permission.success) return failure("unavailable");
      const grant = { ...permission.data };
      const deadline = readDeadline(grant, started);
      if (deadline === undefined) return failure("unavailable");
      const beforeTransport = this.options.clock.now();
      if (cancellation.cancelled) return failure("cancelled");
      if (!withinReadWindow(beforeTransport, started, deadline)) return failure("unavailable");
      const maxBytes = this.options.maxResponseBytes;
      const response = await this.options.transport.read({ endpoint, maxBytes, cancellation });
      if (cancellation.cancelled) return failure("cancelled");
      const result = interpret(response, request, grant.sourceId, maxBytes);
      if (!result.success && result.error.code === "cancelled") return result;
      const checkedAt = this.options.clock.now();
      if (!withinReadWindow(checkedAt, beforeTransport, deadline)) return failure("unavailable");
      return result.success ? { success: true, data: { plan: result.data, checkedAt, deadline } } : result;
    } catch {
      return failure(cancellation.cancelled ? "cancelled" : "unavailable");
    }
  }
}

function faultCode(cancelled: () => boolean): "cancelled" | "unavailable" {
  try {
    return cancelled() ? "cancelled" : "unavailable";
  } catch {
    return "unavailable";
  }
}

function interpret(
  response: Result<MetadataResponse, TransportFailure>,
  request: MetadataRequest,
  sourceId: string,
  maxBytes: number,
): Result<ResolvedPlan, ReadFailure> {
  if (!response.success) {
    const code = response.error?.code;
    if (code === "oversize") return failure("invalid-plan");
    return failure(code === "cancelled" ? "cancelled" : "unavailable");
  }
  const { status, body } = response.data;
  if (status === 404) return failure("not-found");
  // HTTP 401/403 deny this metadata read; they do not carry host revocation authority.
  if (status !== 200) return failure("unavailable");
  if (!withinBytes(body, maxBytes)) return failure("invalid-plan");
  return validatePlan(body, request, sourceId);
}

function snapshotRequest(request: MetadataRequest): MetadataRequest {
  const context = Object.freeze({
    authorizationId: request.context.authorizationId,
  });
  const definition = request.definition;
  return Object.freeze({
    kind: request.kind,
    context,
    ...(definition ? { definition: Object.freeze({ pluginId: definition.pluginId, definitionVersion: definition.definitionVersion }) } : {}),
  });
}
