import { type Cancellation, parseResolvedPlan } from "@pylons/contracts";
import { createRuntime, createVersionOwnership, type Runtime } from "@pylons/core";

interface TitleRequest {
  service: { loadTitle(): Promise<string> };
  authorized(): boolean;
  current(): boolean;
  signal: AbortSignal;
  publish(title: string): void;
}

const capability = { capabilityId: "editor.loadTitle", contractVersion: "1.0.0" };
const authorizationId = "editor.local";
const revision = "title-v1";
const plan = parseResolvedPlan({
  schemaVersion: 3,
  inventory: { schemaVersion: 3, revision, installations: [] },
  definitions: [],
  configs: [],
  provenance: { sourceId: "editor", revision, authorizationId },
});

export function cancellationFrom(signal: AbortSignal): Cancellation {
  return {
    get cancelled() {
      return signal.aborted;
    },
    onCancel(listener) {
      const notify = () => listener();
      if (signal.aborted) notify();
      else signal.addEventListener("abort", notify, { once: true });
      return { dispose: () => signal.removeEventListener("abort", notify) };
    },
  };
}

async function deny(): Promise<never> {
  throw new Error("No extensions allowed");
}

function titleRuntime(service: TitleRequest["service"], isReady: () => boolean) {
  return createRuntime({
    context: { authorizationId },
    host: "browser",
    hostContractVersion: "1.0.0",
    versionOwnership: createVersionOwnership(),
    policy: { evaluate: deny },
    loader: { load: deny },
    supportedContributionKinds: [],
    securityStartupCapabilities: [],
    diagnostics: { write: ({ code }) => console.warn("[title]", code) },
    observer: { observe: () => {} },
    clock: {
      now: () => performance.now(),
      schedule(delay, callback) {
        const timer = setTimeout(callback, delay);
        return { dispose: () => clearTimeout(timer) };
      },
    },
    bounds: { policy: 250, load: 250, activation: 250, invocation: 4000, replacement: 250, cleanup: 250 },
    hostCapabilities: [
      {
        capability,
        isReady,
        provider: {
          async invoke() {
            return { success: true, data: await service.loadTitle() };
          },
        },
      },
    ],
  });
}

export async function closeTitle(runtime: Pick<Runtime, "revoke" | "shutdown">) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("cleanup-timeout")), 500);
  });
  try {
    // Start both synchronous fences before waiting for either cleanup.
    const results = await Promise.race([Promise.all([runtime.revoke(), runtime.shutdown()]), deadline]);
    if (results.some((result) => !result.success)) throw new Error("cleanup-failed");
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshTitle(request: TitleRequest): Promise<void> {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([request.signal, lifetime.signal]);
  const expires = performance.now() + 5000;
  const ready = () => request.authorized() && request.current() && !signal.aborted && performance.now() < expires;
  if (!ready()) throw new Error("unavailable");
  if (!plan.success) throw new Error("invalid-plan");
  const runtime = titleRuntime(request.service, ready);
  const timer = setTimeout(() => lifetime.abort(), 5000);
  let cleanup: Promise<boolean> | undefined;
  const close = () => {
    // Abort may start cleanup before the invocation has settled.
    cleanup ??= closeTitle(runtime).then(
      () => true,
      (error: unknown) => {
        console.warn("[title]", error instanceof Error ? error.message : "cleanup-failed");
        return false;
      },
    );
  };
  signal.addEventListener("abort", close, { once: true });
  let title: string;
  let clean: boolean | undefined;
  try {
    const applied = await runtime.apply(plan.data);
    if (!applied.success) throw new Error(applied.error.code);
    if (!ready()) throw new Error("unavailable");
    const result = await runtime.invoke(capability, null, { cancellation: cancellationFrom(signal) });
    if (!result.success) throw new Error(result.error.code);
    if (typeof result.data !== "string") throw new Error("invalid-title");
    title = result.data;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", close);
    close();
    clean = await cleanup;
  }
  if (!clean) throw new Error("cleanup-failed");
  // Never hand the caller a value to publish across another await.
  if (!ready()) throw new Error("unavailable");
  request.publish(title);
}
