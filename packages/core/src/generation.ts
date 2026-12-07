import type {
  ActivatedInstance,
  Cancellation,
  Capability,
  Generation as GenerationDescriptor,
  PluginFactory,
  Provider,
  Result,
  RuntimeSnapshot,
  RuntimeState,
} from "@pylons/contracts";
import { ActivationFlight } from "./activationflight.js";
import { bounded } from "./boundary.js";
import { CancellationSource } from "./cancellation.js";
import type { EvaluateSelection } from "./candidate.js";
import type { Observation, Publication } from "./observation.js";
import { ProvisionalProviders } from "./providerregistry.js";
import { OwnedResources, type RetirementOwner } from "./resourceownership.js";
import { evaluateSelection, type Selection } from "./selection.js";
import type { CoreFailure, RuntimeServices } from "./types.js";

export interface GenerationOwner extends RetirementOwner {
  readonly admission: Cancellation;
  current(generation: Generation): boolean;
  owned(generation: Generation): boolean;
  admittingEpoch(): Cancellation | undefined;
  dependencies(generation: Generation, cancellation: Cancellation): Promise<boolean>;
  requiredReady(generation: Generation, sampled?: Set<Generation>): boolean;
  abandon(generation: Generation): void;
  reserve(generation: Generation): boolean;
}

export class Generation {
  state: RuntimeState;
  failureCode: RuntimeSnapshot["failureCode"];
  readonly providers: ProvisionalProviders;
  readonly resources: OwnedResources;
  readonly #descriptor: Pick<GenerationDescriptor, "definition" | "generationId">;
  instance: ActivatedInstance | undefined;
  flight: ActivationFlight | undefined;
  desiredRevision: string;
  appliedRevision: string | undefined;
  replacing = false;
  readonly lifetime = new CancellationSource();
  #latest: Publication | undefined;
  #announced = false;
  #retirement: Promise<boolean> | undefined;

  readonly #options: RuntimeServices;
  readonly #observation: Observation;
  readonly #owner: GenerationOwner;

  constructor(
    public selection: Selection,
    generationId: string,
    options: RuntimeServices,
    observation: Observation,
    public evaluate: EvaluateSelection,
    owner: GenerationOwner,
  ) {
    this.#options = options;
    this.#observation = observation;
    this.#owner = owner;
    this.state = selection.state;
    this.desiredRevision = selection.configuration.revision;
    this.appliedRevision = selection.extension ? undefined : selection.configuration.revision;
    this.#descriptor = Object.freeze({
      definition: selection.installation.definition,
      generationId,
    });
    this.providers = new ProvisionalProviders(
      selection.extension?.provides ?? [],
      () => this.#generation(),
      observation,
      () => this.#current(),
    );
    this.resources = new OwnedResources(
      options.clock,
      options.bounds.cleanup,
      () => {
        observation.diagnose("cleanup-failed");
        if (this.#owner.owned(this)) this.#transition(this.state, "cleanup-failed");
      },
      owner,
    );
  }

  get closed(): boolean {
    return this.#retirement !== undefined;
  }

  snapshot(): RuntimeSnapshot {
    return Object.freeze({
      generation: this.#generation(),
      ...(this.selection.extension ? { extensionId: this.selection.extension.id } : {}),
      state: this.state,
      ...(this.failureCode ? { failureCode: this.failureCode } : {}),
    });
  }

  #generation(): GenerationDescriptor {
    return Object.freeze({
      ...this.#descriptor,
      desiredRevision: this.desiredRevision,
      ...(this.appliedRevision ? { appliedRevision: this.appliedRevision } : {}),
    });
  }

  setState(state: RuntimeState, failureCode?: RuntimeSnapshot["failureCode"]): void {
    if (!this.closed && this.#owner.current(this)) this.#transition(state, failureCode);
  }

  #transition(state: RuntimeState, failureCode?: RuntimeSnapshot["failureCode"]): void {
    const closed = this.closed;
    const epoch = this.#owner.admission;
    this.state = state;
    this.failureCode = failureCode;
    const entry: Publication = {
      event: { kind: "state-changed", snapshot: this.snapshot() },
      current: () => this.#latest === entry && (closed || (epoch === this.#owner.admission && this.#current())),
      publishing: () => {
        this.#announced = true;
      },
      terminal: closed ? false : undefined,
    };
    this.#latest = entry;
    this.#observation.emit(entry);
  }

  commitRetirement(): void {
    // Displacement is irreversible even if the rest of the apply is fenced.
    if (this.#announced && this.#latest) this.#observation.commit(this.#latest);
  }

  #current(): boolean {
    return !this.closed && this.#owner.current(this);
  }

  #canActivate(cancellation: Cancellation): boolean {
    return !cancellation.cancelled && this.#current() && !!this.#owner.admittingEpoch();
  }

  locallyReady(): boolean {
    if (!this.#current() || this.replacing || this.failureCode || !this.selection.eligible) return false;
    return this.state === "declaration-only" || (this.state === "ready" && this.providers.complete());
  }

  ready(sampled?: Set<Generation>): boolean {
    if (!this.locallyReady()) return false;
    sampled?.add(this);
    return this.#owner.requiredReady(this, sampled) && this.#current();
  }

  provider(capability: Capability, sampled?: Set<Generation>): Provider | undefined {
    return this.ready(sampled) ? this.providers.get(capability) : undefined;
  }

  async allowed(replacement?: Selection, caller?: Cancellation): Promise<boolean> {
    const admission = replacement ? this.lifetime : this.#owner.admittingEpoch();
    const current = () =>
      !caller?.cancelled && this.#owner.current(this) && !this.closed && !admission?.cancelled && (!!replacement || this.#owner.admittingEpoch() === admission);
    if (!admission || !current()) return false;
    const cancellation = new CancellationSource(caller ? [this.lifetime, admission, caller] : [this.lifetime, admission]);
    let decision: Awaited<ReturnType<typeof evaluateSelection>>;
    try {
      decision = await evaluateSelection(replacement ?? this.selection, this.evaluate, this.#options, cancellation);
    } finally {
      cancellation.dispose();
    }
    // Unsubscribing a caller can reenter before a policy decision is acted upon.
    if (decision.kind !== "value" || !current()) return false;
    if (decision.value === "allow") return true;
    this.#observation.diagnose("admission-denied");
    if (current()) void this.close("denied");
    return false;
  }

  demand(cancellation: Cancellation, startup = false): Promise<Result<undefined, CoreFailure>> {
    const admission = this.#owner.admission;
    if (this.ready()) return this.#admitDemand(cancellation, admission);
    if (this.closed || !this.#owner.current(this) || !this.#owner.admittingEpoch() || !this.selection.eligible || this.replacing)
      return Promise.resolve({ success: false, error: { code: "unavailable" } });
    if (this.state === "failed" || this.state === "restart-required" || this.failureCode)
      return Promise.resolve({ success: false, error: { code: "blocked" } });
    // A settled flight records activation, not readiness, and cannot be restarted.
    if (this.flight && !this.flight.pending) return Promise.resolve({ success: false, error: { code: "unavailable" } });
    this.flight ??= new ActivationFlight(
      (signal) => this.#activate(signal),
      () => this.#owner.abandon(this),
    );
    return this.flight.join(cancellation, startup);
  }

  async #admitDemand(cancellation: Cancellation, admission: Cancellation): Promise<Result<undefined, CoreFailure>> {
    const unavailable: Result<undefined, CoreFailure> = { success: false, error: { code: "unavailable" } };
    if (this.#owner.admittingEpoch() !== admission) return unavailable;
    const allowed = await this.allowed(undefined, cancellation);
    const cancelled = cancellation.cancelled;
    if (!this.#current() || this.#owner.admittingEpoch() !== admission) return unavailable;
    if (cancelled) return { success: false, error: { code: "cancelled" } };
    return allowed ? { success: true, data: undefined } : unavailable;
  }

  async #activate(cancellation: Cancellation): Promise<Result<undefined, CoreFailure>> {
    const unavailable: Result<undefined, CoreFailure> = { success: false, error: { code: "unavailable" } };
    if (!this.#canActivate(cancellation)) return unavailable;
    if (!(await this.allowed()) || cancellation.cancelled) return this.#fail("activation-failed");
    const dependencies = await this.#owner.dependencies(this, cancellation);
    if (!dependencies || !(await this.allowed()) || cancellation.cancelled) return this.#fail("dependency-missing");
    const { extension, binding } = this.selection;
    if (!extension) {
      this.setState("declaration-only");
      return { success: true, data: undefined };
    }
    if (!binding) return this.#fail("load-failed");
    const reserved = this.#owner.reserve(this);
    if (!this.#canActivate(cancellation)) return unavailable;
    if (!reserved) {
      this.setState("restart-required");
      return { success: false, error: { code: "restart-required" } };
    }
    this.setState("loading");
    if (!this.#canActivate(cancellation)) return unavailable;
    const load = await bounded(
      () => this.#options.loader.load({ definition: this.selection.definition, extension, binding, host: this.#options.host, cancellation }),
      this.#options.clock,
      this.#options.bounds.load,
      cancellation,
    );
    if (load.kind !== "value") return this.#fail("load-failed", load.kind === "timeout" ? "timeout" : "unavailable");
    if (!load.value.success) return this.#fail("load-failed");
    const factory = load.value.data;
    if (!(await this.allowed()) || cancellation.cancelled) return this.#fail("activation-failed");
    return this.#initialize(factory, cancellation);
  }

  async #initialize(factory: PluginFactory, cancellation: Cancellation): Promise<Result<undefined, CoreFailure>> {
    this.setState("activating");
    if (!this.#canActivate(cancellation)) return { success: false, error: { code: "unavailable" } };
    const activated = await bounded(
      async () => {
        let result: Awaited<ReturnType<PluginFactory["activate"]>>;
        try {
          result = await factory.activate({
            generation: this.#generation(),
            host: this.#options.host,
            configuration: this.selection.configuration,
            cancellation,
            providers: this.providers.activationPort(cancellation),
            resources: this.resources,
          });
        } finally {
          this.providers.seal();
        }
        if (result.success) this.resources.own(result.data);
        return result;
      },
      this.#options.clock,
      this.#options.bounds.activation,
      cancellation,
      () => this.providers.seal(),
    );
    if (activated.kind !== "value") return this.#fail("activation-failed", activated.kind === "timeout" ? "timeout" : "unavailable");
    if (!activated.value.success) return this.#fail("activation-failed");
    if (!this.providers.complete()) return this.#fail("activation-failed", "provider-not-ready");
    if (
      !(await this.#owner.dependencies(this, cancellation)) ||
      !(await this.allowed()) ||
      cancellation.cancelled ||
      !this.providers.complete() ||
      !this.#owner.requiredReady(this) ||
      !this.#canActivate(cancellation)
    )
      return this.#fail("activation-failed");
    this.instance = activated.value.data;
    this.appliedRevision = this.selection.configuration.revision;
    this.setState("ready");
    if (!this.#canActivate(cancellation)) return { success: false, error: { code: "unavailable" } };
    this.providers.publish();
    return this.ready() ? { success: true, data: undefined } : { success: false, error: { code: "unavailable" } };
  }

  async #fail(code: NonNullable<RuntimeSnapshot["failureCode"]>, outcome: CoreFailure["code"] = "unavailable"): Promise<Result<undefined, CoreFailure>> {
    this.providers.close();
    if (this.#current()) this.setState(code === "dependency-missing" ? "blocked" : "failed", code);
    if (this.#current()) this.#observation.diagnose(code === "load-failed" ? "load-failed" : "activation-failed");
    await this.resources.close();
    return { success: false, error: { code: outcome } };
  }

  close(state?: RuntimeState, deferCleanup = false): Promise<boolean> {
    if (this.#retirement) {
      if (state && (state !== this.state || !this.#latest?.terminal)) this.#transition(state, this.failureCode);
      return this.#retirement;
    }
    let finish = (_success: boolean) => {};
    const retirement = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    // Cancellation, observers and disposal can all reenter shutdown.
    this.#retirement = retirement;
    this.#owner.trackRetirement(retirement);
    this.#latest = undefined;
    // Queue withdrawals before cancellation can reenter and commit a terminal state.
    this.#observation.collectTerminal(() => {
      this.providers.close();
      this.lifetime.cancel();
      this.flight?.close();
      if (!this.#latest) this.#transition(state ?? "stopped");
    });
    const cleanup = () => this.resources.close();
    void (deferCleanup ? Promise.resolve().then(cleanup) : cleanup()).then(finish);
    return retirement;
  }
}
