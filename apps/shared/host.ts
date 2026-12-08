import type { ArtifactLoader, Cancellation, Capability, Host, InvocationFailure, JsonValue, LifecycleEvent, Result } from "@pylons/contracts";
import { createRuntime, createVersionOwnership, type Runtime } from "@pylons/core";
import type { HttpTransport } from "@pylons/source-http";
import { type AcquisitionReceipt, MetadataAcquisition } from "./acquisition.js";
import { authenticate, type Credential, SecurityPolicy } from "./authority.js";
import type { Artifact } from "./definitions.js";
import { DiagnosticHistory } from "./diagnostic-history.js";
import { diagnosticView } from "./diagnostic-view.js";
import { DemoError, document, object, reference, security, type Tenant, tenant, tenants, validation, validResult } from "./domain.js";
import { HostClock, Signal } from "./lifetime.js";
import { diagnostics, loggingReport } from "./logging.js";
import { metadataPorts } from "./source.js";
import type { SourceOutcome } from "./source-outcomes.js";
import { type RemoteEvent, traceContext } from "./trace-contract.js";

const denied: Result<JsonValue, InvocationFailure> = { success: false, error: { code: "denied" } };
const validationDenied = { code: 2, error: "invocation-failed" };

export class DemoHost {
  readonly clock = new HostClock();
  readonly #policy = new SecurityPolicy();
  private readonly ownership = createVersionOwnership();
  readonly #runtimes = new Map<Tenant, Runtime>();
  readonly #metadata = new Map<Tenant, MetadataAcquisition>();
  readonly #startupReceipts = new Map<Tenant, AcquisitionReceipt>();
  #startupCurrent: (() => boolean) | undefined;
  #browserStarted = false;
  #startupFailed = false;
  private metadataEnabled = true;
  private readonly events = new DiagnosticHistory<{ host: Host; scope: Tenant; event: LifecycleEvent; at: number }>();
  private readonly sourceOutcomes = new DiagnosticHistory<SourceOutcome>();
  private readonly changed = new Set<() => void>();
  private readonly remote = new DiagnosticHistory<RemoteEvent & { readonly host: Host; readonly order: number; readonly at: number }>();
  #remoteOrder = 0;
  private closing = false;
  private readonly disposers: (() => void)[] = [];
  private rootsOwned = 0;
  private rootsCleaned = 0;
  private stopped: Promise<{ results: Result<undefined, { readonly code: "cleanup-failed" }>[]; report: ReturnType<DemoHost["report"]> }> | undefined;
  get closed(): boolean {
    return this.closing;
  }
  get browserStartup(): "loading" | "failed" | "ready" | "signed-out" | "revoked" {
    if (!this.metadataEnabled) return "signed-out";
    if (this.#browserStarted) return "ready";
    if (tenants.some((scope) => !this.#policy.permits(scope))) return "revoked";
    const failed = [...this.#startupReceipts.values()].some((receipt) => receipt.current() && !discoverySucceeded(receipt));
    return this.#startupFailed || failed ? "failed" : "loading";
  }
  constructor(
    readonly host: Host,
    readonly origin: string,
    readonly loader: ArtifactLoader,
    readonly artifacts: readonly Artifact[],
    transport?: HttpTransport,
  ) {
    Reflect.set(globalThis, "__pylonsDemoEvent", (value: RemoteEvent) => {
      const runtime = value.tenant === "a" || value.tenant === "b" ? this.#runtimes.get(value.tenant) : undefined;
      const snapshot = runtime
        ?.snapshots()
        .find((entry) => entry.generation.definition.pluginId === value.plugin && entry.generation.generationId === value.generation);
      this.remote.push({
        ...value,
        desired: snapshot?.generation.desiredRevision ?? value.desired,
        applied: snapshot?.generation.appliedRevision ?? "none",
        host,
        at: this.clock.now(),
        // Assign at append, after observation can no longer reenter.
        order: this.#remoteOrder++,
      });
    });
    for (const scope of tenants) this.#runtimes.set(scope, this.#createRuntime(scope, transport));
  }
  #createRuntime(scope: Tenant, transport?: HttpTransport): Runtime {
    const ports = metadataPorts(this.origin, this.host, scope, this.clock, transport);
    this.#metadata.set(
      scope,
      new MetadataAcquisition(scope, ports, this.clock, (outcomes) => {
        for (const outcome of outcomes) this.sourceOutcomes.push(outcome);
        this.notify();
      }),
    );
    return createRuntime({
      context: ports.context,
      host: this.host,
      hostContractVersion: "1",
      loader: this.loader,
      policy: {
        evaluate: async (request) => {
          const assigned =
            request.definition.identity.pluginId === "basic-validation" || (scope === "b" && request.definition.identity.pluginId === "reference-required");
          return assigned &&
            this.#policy.permits(scope) &&
            request.context.authorizationId === ports.context.authorizationId &&
            request.selection.enabled &&
            request.binding?.loaderId === "loader-mf"
            ? { kind: "allow" }
            : { kind: "deny", code: "unauthorized" };
        },
      },
      clock: this.clock,
      observer: { observe: (event) => this.observe(scope, event) },
      diagnostics,
      bounds: { policy: 1000, load: 1500, activation: 1500, invocation: 1000, replacement: 1000, cleanup: 1000 },
      supportedContributionKinds: ["demo:validation"],
      securityStartupCapabilities: [security],
      versionOwnership: this.ownership,
      hostCapabilities: [
        {
          capability: security,
          // Core can check the host capability during startup without opening validation admission.
          isReady: () => this.#policy.ready || this.#startupCurrent?.() === true,
          provider: {
            async invoke() {
              return { success: true, data: null };
            },
          },
        },
      ],
    });
  }
  #runtime(scope: Tenant): Runtime {
    const runtime = this.#runtimes.get(scope);
    if (!runtime) throw new DemoError();
    return runtime;
  }
  describe(scope: Tenant) {
    const runtime = this.#runtime(scope);
    return { snapshots: runtime.snapshots(), metadata: runtime.metadata() };
  }
  onState(scope: Tenant, listener: () => void) {
    return this.#runtime(scope).onState(listener);
  }
  startup(scope: Tenant) {
    return this.#runtime(scope).startup();
  }
  own(dispose: () => void): void {
    this.rootsOwned++;
    if (this.closing) {
      dispose();
      this.rootsCleaned++;
    } else this.disposers.push(dispose);
  }
  discover(scope: Tenant) {
    return this.#acquire(scope, true);
  }
  refresh(scope: Tenant) {
    return this.#acquire(scope, false);
  }
  beginWebDiscovery(scope: Tenant) {
    return this.#beginAcquisition(scope, true);
  }
  #canAcquire(scope: Tenant): boolean {
    return !this.closing && this.metadataEnabled && this.#policy.permits(scope);
  }
  #beginAcquisition(scope: Tenant, catalog: boolean) {
    const metadata = this.#metadata.get(scope);
    if (!metadata) throw new DemoError();
    return metadata.begin(this.#runtime(scope), () => this.#canAcquire(scope), catalog);
  }
  #acquire(scope: Tenant, catalog: boolean) {
    const startup = this.host === "browser" && !this.#browserStarted;
    const { completed } = this.#beginAcquisition(scope, catalog || startup);
    if (startup && this.#canAcquire(scope)) {
      this.#startupFailed = false;
      this.notify();
    }
    if (!startup) return completed;
    return completed.then(async (receipt) => {
      if (receipt.current()) await this.#completeBrowserStartup(scope, receipt);
      return receipt;
    });
  }
  async #completeBrowserStartup(scope: Tenant, receipt: AcquisitionReceipt): Promise<void> {
    this.#startupReceipts.set(scope, receipt);
    const receipts = tenants.map((tenant) => this.#startupReceipts.get(tenant));
    const current = () => receipts.every((entry) => entry?.current() && discoverySucceeded(entry));
    if (!current()) {
      this.notify();
      return;
    }
    this.#startupCurrent = current;
    const started = await Promise.all(tenants.map((tenant) => this.startup(tenant)))
      .then((results) => results.every((result) => result.success))
      .catch(() => false);
    if (this.#startupCurrent !== current) return;
    this.#startupCurrent = undefined;
    if (!current()) return;
    if (started) {
      this.#browserStarted = this.#policy.initialize(true);
      this.#startupReceipts.clear();
    }
    this.#startupFailed = !this.#browserStarted;
    this.notify();
  }
  async validate(token: unknown, input: unknown, baseOnly = false, routedTenant?: unknown, plan?: Cancellation) {
    const credential = authenticate(token);
    if (!credential || !document(input)) return { code: 2, error: "input-or-auth-failed" };
    if (!this.#policy.ready || this.closing) return { code: 2, error: "security-not-ready" };
    const scope = routedTenant === undefined ? credential.tenant : routedTenant;
    if (!tenant(scope)) return { code: 2, error: "input-or-auth-failed" };
    const capabilities = scope === "b" && !baseOnly ? [reference, validation] : [validation];
    const runtime = this.#runtime(scope);
    // Both capabilities belong to one result; a completed branch must not retire its authorization early.
    return this.#policy.run<{ code: number; error?: string }>(scope, credential, capabilities, validationDenied, async ({ cancellation }) => {
      const subscription = plan?.onCancel(() => cancellation.cancel());
      try {
        return await validateCapabilities(runtime, capabilities, input, cancellation);
      } finally {
        subscription?.dispose();
      }
    });
  }
  private invoke(scope: Tenant, credential: Credential, capability: Capability, input: JsonValue) {
    return this.#policy.run(scope, credential, [capability], denied, ({ cancellation }) =>
      this.#runtime(scope).invoke(capability, input, traceContext(cancellation)),
    );
  }
  onDiagnostics(listener: () => void): { dispose(): void } {
    this.changed.add(listener);
    return {
      dispose: () => {
        this.changed.delete(listener);
      },
    };
  }
  private observe(scope: Tenant, event: LifecycleEvent): void {
    this.events.push({ host: this.host, scope, event, at: this.clock.now() });
    if (event.kind === "provider-changed") this.notify();
  }
  private notify(): void {
    if (this.closing) return;
    for (const listener of this.changed) {
      try {
        listener();
      } catch {
        // Private observers cannot change authority or source port results.
      }
    }
  }
  initializeSecurity(ready: boolean): void {
    if (this.closing) return;
    this.metadataEnabled = ready;
    const fenced = ready ? [] : this.fenceMetadata();
    // Explicit recovery can reopen reads, but cannot certify a browser that has not finished startup.
    this.#policy.initialize(ready && (this.host !== "browser" || this.#browserStarted));
    for (const cancel of fenced) cancel?.();
    this.notify();
  }
  private fenceMetadata() {
    this.#startupReceipts.clear();
    this.#startupCurrent = undefined;
    this.#startupFailed = false;
    return tenants.map((scope) => this.#metadata.get(scope)?.fence());
  }
  private revoke(scope: Tenant) {
    const fenced = this.#metadata.get(scope)?.fence();
    this.#startupReceipts.delete(scope);
    const startupChanged = this.host === "browser" && !this.#browserStarted && this.#policy.permits(scope);
    this.#policy.revoke(scope);
    const result = this.#runtime(scope).revoke();
    fenced?.();
    if (startupChanged) this.notify();
    return result;
  }
  async pair(scope: Tenant) {
    if (!this.#policy.ready || !this.#policy.permits(scope)) {
      return { results: [denied, denied], subscriptions: 0 };
    }
    const runtime = this.#runtime(scope);
    const first = new Signal();
    const second = new Signal();
    const pending = [runtime.demand(validation, first), runtime.demand(validation, second)];
    first.cancel();
    const results = await Promise.all(pending);
    return { results, subscriptions: first.pending + second.pending };
  }
  diagnosticHistory() {
    return {
      closing: this.closing,
      security: this.#policy.ready,
      events: structuredClone(this.events.snapshot()),
      sourceOutcomes: this.sourceOutcomes.snapshot().map((entry) => ({ ...entry })),
    };
  }
  report() {
    const { closing, security, events, sourceOutcomes } = this.diagnosticHistory();
    return {
      host: this.host,
      closing,
      security,
      timers: this.clock.pending,
      rootsOwned: this.rootsOwned,
      rootsCleaned: this.rootsCleaned,
      snapshots: Object.fromEntries(tenants.map((scope) => [scope, this.#runtime(scope).snapshots()])),
      events,
      sourceOutcomes,
      remote: this.remote.snapshot().map((entry) => ({ ...entry })),
      logging: loggingReport(),
    };
  }
  shutdown() {
    if (this.stopped) return this.stopped;
    const stopped = Promise.withResolvers<Awaited<ReturnType<DemoHost["stop"]>>>();
    this.stopped = stopped.promise;
    void this.stop().then(stopped.resolve, stopped.reject);
    return stopped.promise;
  }
  private async stop() {
    this.closing = true;
    const fenced = this.fenceMetadata();
    this.#policy.initialize(false);
    const pending = tenants.map((scope) => this.#runtime(scope).shutdown());
    for (const cancel of fenced) cancel?.();
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose();
      } catch {
        diagnostics.write({ level: "error", code: "cleanup-failed" });
      }
      this.rootsCleaned++;
    }
    const results = await Promise.all(pending);
    return { results, report: this.report() };
  }
  command(value: unknown): Promise<unknown> {
    return this.respond(value, (response) => response);
  }
  async respond<T>(value: unknown, accept: (response: unknown) => T): Promise<T> {
    if (!this.closing && object(value)) {
      const scope = value.tenant === "b" ? "b" : "a";
      if (value.op === "discover") return accept((await this.discover(scope)).response());
      if (value.op === "refresh") return accept((await this.refresh(scope)).response().result);
    }
    return accept(await this.runCommand(value));
  }
  private async runCommand(value: unknown): Promise<unknown> {
    if (!object(value)) return { error: "input-failed" };
    if (this.closing && value.op !== "report" && value.op !== "diagnostics" && value.op !== "shutdown" && value.op !== "exit") return { error: "closed" };
    const scope = value.tenant === "b" ? "b" : "a";
    if (value.op === "security") {
      this.initializeSecurity(value.ready === true);
      if (value.ready === true && this.host === "browser" && !this.#browserStarted) return { success: false, error: { code: "blocked" } };
      return this.startup(scope);
    }
    if (value.op === "pair") return this.pair(scope);
    if (value.op === "validate") return this.validate(value.token, value.document, value.baseOnly === true, value.tenant);
    if (value.op === "revoke" && (value.tenant === "a" || value.tenant === "b")) {
      return this.revoke(value.tenant);
    }
    if (value.op === "deny-reference") {
      const credential = authenticate(value.token);
      if (!credential) return { error: "auth-failed" };
      this.#policy.denyReference(credential);
      return { success: true };
    }
    if (value.op === "invoke") {
      const credential = authenticate(value.token);
      if (!credential || !document(value.document)) return { error: "auth-failed" };
      if (value.tenant !== undefined && !tenant(value.tenant)) return denied;
      const capability = value.capability === "reference" ? reference : validation;
      return this.invoke(scope, credential, capability, value.document);
    }
    if (value.op === "shutdown") return this.shutdown();
    if (value.op === "diagnostics") return diagnosticView(this);
    return this.report();
  }
}

function discoverySucceeded(receipt: AcquisitionReceipt): boolean {
  const { result, catalog } = receipt.response();
  return result.success && catalog.every((ok) => ok);
}

async function validateCapabilities(runtime: Runtime, capabilities: readonly Capability[], input: JsonValue, cancellation: Signal) {
  for (const capability of capabilities) {
    if (cancellation.cancelled) return validationDenied;
    if (!(await runtime.demand(capability, cancellation)).success) return { code: 2, error: "demand-failed" };
  }
  if (cancellation.cancelled) return validationDenied;
  const results = await Promise.all(capabilities.map((capability) => runtime.invoke(capability, input, traceContext(cancellation))));
  if (results.some((result) => !result.success)) return validationDenied;
  return { code: results.every((result) => result.success && validResult(result.data)) ? 0 : 1 };
}
