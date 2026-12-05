import type { ActivationContext, InvocationContext } from "@pylons/contracts";
import { LoggerFactory } from "slf";
import { object, tenant } from "./domain.js";

export type TraceKind = "evaluation" | "activation" | "invocation" | "acquired" | "cleanup" | "replacement";
export interface RemoteEvent {
  readonly kind: TraceKind;
  readonly plugin: string;
  readonly tenant: string;
  readonly generation: string;
  readonly desired: string;
  readonly applied: string;
  readonly resource?: string;
  readonly traceId?: string;
  readonly minimalContext?: boolean;
}

export function traceContext(cancellation: InvocationContext["cancellation"]): InvocationContext {
  return { cancellation, hostContext: Object.freeze({ traceId: crypto.randomUUID() }) };
}

export function invocationTrace({ cancellation, hostContext, ...extra }: InvocationContext): Pick<RemoteEvent, "traceId" | "minimalContext"> {
  const traceId = object(hostContext) && typeof hostContext.traceId === "string" ? hostContext.traceId : undefined;
  return { ...(traceId === undefined ? {} : { traceId }), minimalContext: !!cancellation && Reflect.ownKeys(extra).length === 0 };
}
export function configTenant(context: ActivationContext) {
  const values = context.configuration.values;
  return object(values) && tenant(values.tenant) ? values.tenant : undefined;
}

export function remoteEvent(kind: TraceKind, plugin: string, context?: ActivationContext, extra: Partial<RemoteEvent> = {}): void {
  const generation = context?.generation;
  const event: RemoteEvent = {
    kind,
    plugin,
    tenant: (context && configTenant(context)) ?? "shared",
    generation: generation?.generationId ?? "module",
    desired: generation?.desiredRevision ?? "none",
    applied: generation?.appliedRevision ?? "none",
    ...extra,
  };
  const receiver: unknown = Reflect.get(globalThis, "__pylonsDemoEvent");
  if (typeof receiver === "function") receiver(event);
  LoggerFactory.getLogger(plugin === "basic-validation" ? "pylons:demo-basic" : "pylons:demo-reference").debug(`demo ${kind}`);
}
export function acquired(context: ActivationContext, plugin: string, resource: string, cleanup: () => void, throws = false): void {
  remoteEvent("acquired", plugin, context, { resource });
  context.resources.own({
    async cleanup() {
      cleanup();
      remoteEvent("cleanup", plugin, context, { resource });
      if (throws) throw new Error("SECRET_ERROR_SENTINEL");
      return { success: true, data: undefined };
    },
  });
}
