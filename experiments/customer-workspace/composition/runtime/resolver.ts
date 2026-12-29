import type { Cancellation, LifecycleEvent } from "@pylons/contracts";
import { createRuntime, type RuntimeOptions } from "../../../../packages/core/src/index.ts";
import type { ImplementationRef } from "../implementation.ts";
import type { channel, Factory } from "./channel.ts";

type Admission<T> = {
  readonly extensionId: string;
  readonly pluginId: string;
  readonly allowed: () => boolean;
  readonly valid: (implementation: T) => boolean;
  readonly beforePublish?: () => Promise<void>;
  readonly cleanupFailed: (error: unknown) => void;
};

function cleanup<T>(resource: { dispose(): void }, admission: Admission<T>) {
  try {
    resource.dispose();
  } catch (error) {
    try {
      admission.cleanupFailed(error);
    } catch {
      // Diagnostics must not interrupt withdrawal of other resources.
    }
  }
}

function withdrawal<T>(admission: Admission<T>) {
  const observers = new Set<{ dispose(): void }>();
  let closed = false;
  return {
    subscribe(notify: () => void) {
      const observer = { dispose: notify };
      if (closed) cleanup(observer, admission);
      else observers.add(observer);
    },
    close() {
      closed = true;
      for (const observer of observers) cleanup(observer, admission);
      observers.clear();
    },
  };
}

function publish<T>(factory: Factory<T>, current: () => boolean, cancellation: Cancellation, active: Set<() => void>, admission: Admission<T>) {
  const owned = factory();
  if (!owned || typeof owned.dispose !== "function") throw Error("invalid resource");
  const signal = withdrawal(admission);
  let closed = false;
  let subscription: ReturnType<Cancellation["onCancel"]> | undefined;
  function dispose() {
    if (closed) return;
    closed = true;
    active.delete(dispose);
    signal.close();
    if (subscription) cleanup(subscription, admission);
    cleanup(owned, admission);
  }
  // Retirement fences precede observer delivery, and authority reads can reenter disposal.
  const activeLease = () => active.has(dispose) && current() && active.has(dispose);
  function check() {
    if (activeLease()) return;
    dispose();
    throw Error("stale lease");
  }
  try {
    const implementation = owned.implementation;
    if (!admission.valid(implementation)) throw Error("invalid implementation");
    active.add(dispose);
    subscription = cancellation.onCancel(dispose);
    if (closed) cleanup(subscription, admission);
    check();
    return Object.freeze({
      dispose,
      active: activeLease,
      onWithdraw: signal.subscribe,
      async use<R>(consume: (implementation: T) => R | Promise<R>) {
        check();
        const result = await consume(implementation);
        check();
        return result;
      },
    });
  } catch (error) {
    dispose();
    throw error;
  }
}

export function resolver<T>(wire: ReturnType<typeof channel<T>>, options: Omit<RuntimeOptions, "observer">, admission: Admission<T>) {
  const { capability, ref, handshake } = wire;
  const active = new Set<() => void>();
  let ready: string | undefined;
  function observe(event: LifecycleEvent) {
    const generation = event.kind === "provider-changed" ? event.generation : event.snapshot.generation;
    if (generation.definition.pluginId !== admission.pluginId) return;
    if (event.kind === "provider-changed") {
      if (event.capability.capabilityId !== capability.capabilityId || event.capability.contractVersion !== capability.contractVersion) return;
      if (event.ready) {
        ready = generation.generationId;
        return;
      }
    } else if (event.snapshot.extensionId !== admission.extensionId || event.snapshot.state === "ready") return;
    if (ready !== generation.generationId) return;
    ready = undefined;
    // Observers and resource cleanup can synchronously replay another lease's callbacks.
    const retiring = [...active];
    active.clear();
    for (const dispose of retiring) dispose();
  }
  const runtime = createRuntime({ ...options, observer: { observe } });
  const snapshot = () => runtime.snapshots().find((s) => s.extensionId === admission.extensionId && s.generation.definition.pluginId === admission.pluginId);

  async function acquire(target: ImplementationRef<T>, cancellation: Cancellation) {
    if (target.id !== ref.id || target.version !== ref.version) throw Error("unknown reference");
    const generation = snapshot()?.generation;
    if (!generation) throw Error("unavailable");
    const { generationId, definition } = generation;
    const authorized = () =>
      admission.allowed() &&
      !cancellation.cancelled &&
      runtime.metadata().some((entry) => entry.pluginId === definition.pluginId && entry.definitionVersion === definition.definitionVersion);
    function current() {
      if (!authorized() || ready !== generationId) return false;
      const live = snapshot();
      return live?.state === "ready" && live.generation.generationId === generationId;
    }
    if (!authorized() || !(await runtime.demand(capability, cancellation)).success || !current()) throw Error("unavailable");
    const request = wire.request(current);
    const result = await runtime.invoke(capability, handshake, { cancellation, hostContext: request.hostContext });
    const factory = request.finish();
    if (!result.success || result.data !== handshake || !factory) throw Error("handshake failed");
    await admission.beforePublish?.();
    if (!current()) throw Error("stale offer");
    return publish(factory, current, cancellation, active, admission);
  }
  return { runtime, acquire };
}
