import type { Cancellation, Capability, Provider, RuntimeSnapshot } from "@pylons/contracts";
import { CancellationSource } from "./cancellation.js";
import type { Candidate } from "./candidate.js";
import { capabilityKey } from "./compatibility.js";
import { Generation, type GenerationOwner } from "./generation.js";
import type { Observation } from "./observation.js";
import { type PreparedPlan, replaceConfiguration, sameExecutable, sameValues } from "./reconciliation.js";
import type { Selection } from "./selection.js";
import type { SelectedPlan } from "./selectionplan.js";
import { capabilitySelections } from "./selectionplan.js";
import type { HostCapability, RuntimeLifecycle, RuntimeServices } from "./types.js";

type Cleanup = ReturnType<RuntimeLifecycle["shutdown"]>;
export type Fence = () => () => void;
interface DispatchTarget {
  readonly owner: HostCapability | Generation;
  readonly provider: Provider;
}

export class Coordinator implements GenerationOwner {
  readonly lifetime = new CancellationSource();
  readonly generations = new Map<string, Generation>();
  #counter = 0;
  #plan: Candidate | undefined;
  #graph: SelectedPlan = { dependencies: new Map(), cycles: new Set(), blocked: new Set(), optionalMissing: new Set() };
  #selections: readonly Selection[] = [];
  #selectedById = new Map<string, Selection>();
  #revocation: Cleanup | undefined;
  #closing: Cleanup | undefined;
  #admissionCancellation = new CancellationSource();
  #transitionView: readonly RuntimeSnapshot[] | undefined;
  readonly #retirements = new Set<Promise<boolean>>();
  #cleanupFailed = false;

  readonly #observation: Observation;

  constructor(
    readonly options: RuntimeServices,
    observation: Observation,
  ) {
    this.#observation = observation;
  }

  get admission(): Cancellation {
    return this.#admissionCancellation;
  }

  get revoked(): Cleanup | undefined {
    return this.#revocation;
  }

  get closed(): boolean {
    return this.#closing !== undefined;
  }

  admittingEpoch(): Cancellation | undefined {
    return this.#admitting() ? this.#admissionCancellation : undefined;
  }

  admissionCurrent(admission: Cancellation): boolean {
    return admission === this.#admissionCancellation && this.#admitting();
  }

  readinessCurrent(sampled: ReadonlySet<Generation>): boolean {
    // Validate the exact plugin generations without calling host readiness a second time.
    for (const generation of sampled) if (!generation.locallyReady()) return false;
    return true;
  }

  #admitting(): boolean {
    return !this.closed && !this.revoked && !!this.#plan && !this.#transitionView;
  }

  current(generation: Generation): boolean {
    return !this.closed && !this.revoked && this.owned(generation);
  }

  owned(generation: Generation): boolean {
    return this.generations.get(generation.selection.id) === generation;
  }

  #newGeneration(selection: Selection, expected: Generation | undefined): void {
    if (!this.#plan || this.closed || this.revoked || this.generations.get(selection.id) !== expected) return;
    const generation = new Generation(selection, String(++this.#counter), this.options, this.#observation, this.#plan.evaluate, this);
    expected?.commitRetirement();
    this.generations.set(selection.id, generation);
    if (this.#graph.cycles.has(selection.id)) generation.setState("blocked", "dependency-cycle");
    else if (this.#graph.blocked.has(selection.id)) generation.setState("blocked", "dependency-missing");
    else generation.setState(selection.state);
  }

  trackRetirement(cleanup: Promise<boolean>): void {
    this.#retirements.add(cleanup);
    void cleanup.then((success) => {
      this.#retirements.delete(cleanup);
      // A replacement may remove the failed generation before shutdown reports the outcome.
      this.#cleanupFailed ||= !success;
    });
  }

  reserve(generation: Generation): boolean {
    const { selection } = generation;
    if (!selection.extension || !selection.binding) return false;
    return this.options.versionOwnership.reserve({
      definition: selection.installation.definition,
      extensionId: selection.extension.id,
      host: this.options.host,
      binding: selection.binding,
    });
  }

  abandon(generation: Generation): void {
    if (generation.closed || !this.#admitting() || !this.current(generation)) return;
    const plan = this.#plan;
    void generation.close();
    if (this.#plan === plan) this.#newGeneration(generation.selection, generation);
  }

  requiredReady(generation: Generation, sampled?: Set<Generation>): boolean {
    if (!this.#admitting()) return false;
    if (this.#graph.blocked.has(generation.selection.id) || this.#graph.cycles.has(generation.selection.id)) return false;
    const dependencies = this.#graph.dependencies.get(generation.selection.id) ?? [];
    if (!dependencies.every((id) => this.generations.get(id)?.ready(sampled))) return false;
    const required = [...generation.selection.definition.dependencies, ...(generation.selection.extension?.dependencies ?? [])].filter(
      (edge) => edge.required && edge.kind === "capability",
    );
    return required.every((edge) => edge.kind === "capability" && this.target(edge.capability, undefined, sampled));
  }

  async dependencies(generation: Generation, cancellation: Cancellation): Promise<boolean> {
    for (const id of this.#graph.dependencies.get(generation.selection.id) ?? []) {
      const dependency = this.generations.get(id);
      if (!dependency || !(await dependency.demand(cancellation)).success || !(await dependency.allowed()) || !dependency.ready()) return false;
    }
    return this.requiredReady(generation);
  }

  #readyHost(capability: Capability, admission: Cancellation): HostCapability | false | undefined {
    if (!this.admissionCurrent(admission)) return false;
    let host: HostCapability | undefined;
    const key = capabilityKey(capability);
    for (const entry of this.options.hostCapabilities) {
      if (capabilityKey(entry.capability) !== key) continue;
      const ready = entry.isReady();
      if (!this.admissionCurrent(admission)) return false;
      if (!ready) continue;
      if (host) return false;
      host = entry;
    }
    return host;
  }

  resolve(capability: Capability): Generation | undefined {
    if (!this.#admitting()) return undefined;
    const admission = this.admission;
    const matches = capabilitySelections(capability, this.#selections);
    if (matches.length !== 1 || this.#readyHost(capability, admission) !== undefined || !this.admissionCurrent(admission)) return undefined;
    const selected = matches[0];
    return selected ? this.generations.get(selected.id) : undefined;
  }

  target(capability: Capability, expected?: DispatchTarget, sampled?: Set<Generation>): DispatchTarget | undefined {
    const admission = this.admission;
    if (!this.admissionCurrent(admission)) return undefined;
    const [selected, extra] = capabilitySelections(capability, this.#selections);
    if (extra) return undefined;
    const generation = selected && this.generations.get(selected.id);
    if (selected && (!generation || (expected && expected.owner !== generation))) return undefined;
    const plugin = generation?.provider(capability, sampled);
    if (generation && !plugin) return undefined;
    const host = this.#readyHost(capability, admission);
    if (host === false || (host && generation)) return undefined;
    const owner = generation ?? host;
    const provider = generation ? generation.providers.get(capability) : host?.provider;
    if (!owner || !provider || !this.admissionCurrent(admission)) return undefined;
    if (generation && (!this.current(generation) || generation.closed || plugin !== provider)) return undefined;
    if (!expected) return { owner, provider };
    return expected.owner === owner && expected.provider === provider ? expected : undefined;
  }

  securityReady(sampled?: Set<Generation>): boolean {
    return this.#admitting() && this.options.securityStartupCapabilities.every((capability) => this.target(capability, undefined, sampled));
  }

  async admit(target: DispatchTarget, cancellation: Cancellation): Promise<boolean> {
    const admission = this.admission;
    const pending = [target.owner instanceof Generation ? target.owner : undefined];
    for (const capability of this.options.securityStartupCapabilities) {
      const security = this.target(capability);
      if (!security || !this.admissionCurrent(admission)) return false;
      if (security.owner instanceof Generation) pending.push(security.owner);
    }
    const seen = new Set<Generation>();
    while (pending.length > 0) {
      const generation = pending.pop();
      if (!generation || seen.has(generation)) continue;
      seen.add(generation);
      if (!(await generation.allowed(undefined, cancellation)) || cancellation.cancelled || !this.admissionCurrent(admission) || !generation.ready())
        return false;
      pending.push(...(this.#graph.dependencies.get(generation.selection.id) ?? []).map((id) => this.generations.get(id)));
    }
    return this.admissionCurrent(admission);
  }

  async apply({ plan, selections, graph }: PreparedPlan, candidateCurrent: () => boolean): Promise<boolean> {
    if (this.closed || this.#transitionView || !candidateCurrent()) return false;
    const priorAdmission = this.#admissionCancellation;
    const priorView = this.snapshots();
    // Public readiness can call host code; a superseded candidate must not fence the incumbent.
    if (this.closed || this.#admissionCancellation !== priorAdmission || !candidateCurrent()) return false;
    const nextAdmission = new CancellationSource();
    const current = () => !this.closed && !this.revoked && this.#admissionCancellation === nextAdmission;
    this.#transitionView = priorView;
    this.#admissionCancellation = nextAdmission;
    this.#revocation = undefined;
    const publish = this.#observation.batch();
    this.#plan = plan;
    this.#selections = selections;
    this.#selectedById = new Map(selections.map((selection) => [selection.id, selection]));
    this.#graph = graph;
    priorAdmission.cancel();
    await this.#retireSelections(plan.data.inventory.revision, current);
    for (const selection of selections) {
      if (!current()) return false;
      await this.#applySelection(selection, current);
    }
    for (const id of graph.optionalMissing) {
      if (!current()) return false;
      if (this.generations.has(id)) this.#observation.diagnose("unsupported-kind");
    }
    if (!current()) return false;
    this.#transitionView = undefined;
    publish(current);
    return current();
  }

  async #retireSelections(revision: string, current: () => boolean): Promise<void> {
    const cleanup: Promise<boolean>[] = [];
    for (const [id, generation] of this.generations) {
      if (!current()) break;
      const candidate = this.#selectedById.get(id);
      if (!candidate) {
        cleanup.push(this.#removeSelection(generation));
        continue;
      }
      if (!candidate.eligible || this.#graph.blocked.has(id) || this.#graph.cycles.has(id)) {
        generation.desiredRevision = revision;
        cleanup.push(generation.close(candidate.eligible ? "blocked" : candidate.state));
      } else if (!generation.instance && generation.flight?.pending) {
        cleanup.push(generation.close());
      }
    }
    await Promise.all(cleanup);
  }

  #removeSelection(generation: Generation, deferCleanup = false): Promise<boolean> {
    if (this.#plan) generation.desiredRevision = this.#plan.data.inventory.revision;
    return generation.close("stopped", deferCleanup).then((success) => {
      const id = generation.selection.id;
      if (this.owned(generation) && !this.#selectedById.has(id)) {
        // Keep ownership through cleanup, then preserve the terminal record independently of the lookup.
        generation.commitRetirement();
        this.generations.delete(id);
      }
      return success;
    });
  }

  async #applySelection(selection: Selection, candidateCurrent: () => boolean): Promise<void> {
    const existing = this.generations.get(selection.id);
    if (existing?.state === "restart-required" && selection.eligible) {
      existing.desiredRevision = selection.configuration.revision;
      return;
    }
    if (!existing || existing.closed) {
      if (existing) await existing.close();
      if (candidateCurrent()) this.#newGeneration(selection, existing);
      return;
    }
    if (!this.#plan) return;
    existing.desiredRevision = this.#plan.data.inventory.revision;
    existing.evaluate = this.#plan.evaluate;
    if (!sameExecutable(existing.selection, selection)) {
      await existing.close("restart-required");
      if (candidateCurrent()) this.#observation.diagnose("restart-required");
      return;
    }
    if (!existing.failureCode && sameValues(existing.selection, selection)) {
      const eligibilityChanged = existing.selection.eligible !== selection.eligible;
      existing.selection = selection;
      if (eligibilityChanged) existing.setState(selection.state);
      return;
    }
    if (!existing.instance) {
      await existing.close();
      if (candidateCurrent()) this.#newGeneration(selection, existing);
      return;
    }
    await replaceConfiguration(existing, selection, existing.desiredRevision, this.options, this.#observation, candidateCurrent);
  }

  async startup(): ReturnType<RuntimeLifecycle["startup"]> {
    const blocked = { success: false, error: { code: "blocked" } } satisfies Awaited<ReturnType<RuntimeLifecycle["startup"]>>;
    if (!this.#admitting()) return blocked;
    const admission = this.admission;
    const signal = new CancellationSource();
    try {
      const selected = [...this.generations.values()].filter(
        (generation) => generation.selection.eligible && generation.selection.extension?.activation.kind === "startup",
      );
      const security = this.options.securityStartupCapabilities.map((capability) => this.resolve(capability)).filter((value) => value !== undefined);
      const startups = [...new Set([...selected, ...security])];
      const results = await Promise.all(startups.map((generation) => generation.demand(signal, true)));
      if (!results.every((result) => result.success) || !this.admissionCurrent(admission)) return blocked;
      // Earlier branches may be withdrawn while siblings settle or host readiness is sampled.
      const sampled = new Set<Generation>();
      const ready = startups.every((generation) => generation.ready(sampled)) && this.securityReady(sampled);
      if (!ready || !this.admissionCurrent(admission) || !this.readinessCurrent(sampled)) return blocked;
      return { success: true, data: undefined };
    } finally {
      signal.dispose();
    }
  }

  snapshots(): readonly RuntimeSnapshot[] {
    if (this.#transitionView) return this.#transitionView;
    const terminal = this.closed ? "stopped" : this.revoked ? "denied" : undefined;
    const admission = this.admission;
    const snapshots = Object.freeze(
      [...this.generations.values()]
        .filter((generation) => this.#selectedById.has(generation.selection.id))
        .map((generation) => {
          const snapshot = generation.snapshot();
          if (terminal) return snapshot.state === terminal ? snapshot : Object.freeze({ ...snapshot, state: terminal });
          return snapshot.state === "ready" && !this.#snapshotReady(generation)
            ? Object.freeze({ ...snapshot, state: "blocked", failureCode: "dependency-missing" })
            : snapshot;
        }),
    );
    return admission === this.admission ? snapshots : this.snapshots();
  }

  #snapshotReady(generation: Generation): boolean {
    try {
      return generation.ready() && this.#admitting();
    } catch {
      // If the host cannot report dependency readiness, do not advertise a ready provider.
      return false;
    }
  }

  revoke(fence: Fence, deferCleanup: boolean): Cleanup {
    if (this.#closing) return this.#closing;
    if (this.#revocation) {
      // Repeated withdrawal still invalidates any explicit recovery started since the first fence.
      fence()();
      return this.#revocation;
    }
    return this.#retire(fence, deferCleanup, false);
  }

  shutdown(fence: Fence, deferCleanup: boolean): Cleanup {
    return this.#closing ?? this.#retire(fence, deferCleanup, true);
  }

  #retire(fence: Fence, deferCleanup: boolean, terminal: boolean): Cleanup {
    // Install both fences and the cleanup join before cancellation, observers or disposers can reenter.
    const prior = this.#admissionCancellation;
    this.#admissionCancellation = new CancellationSource();
    const cancelCandidate = fence();
    let finish = (_success: boolean) => {};
    const cleanup = new Promise<boolean>((resolve) => {
      finish = resolve;
    }).then((success): Awaited<Cleanup> => (success ? { success: true, data: undefined } : { success: false, error: { code: "cleanup-failed" } }));
    if (terminal) this.#closing = cleanup;
    else this.#revocation = cleanup;
    // Withdrawal is authoritative before callbacks, including for membership already changed by apply.
    this.#transitionView = undefined;
    this.#observation.discard();
    if (terminal) this.lifetime.cancel();
    prior.cancel();
    cancelCandidate();
    this.#observation.flushTerminal();
    for (const [id, generation] of this.generations) {
      if (!terminal && this.closed) break;
      if (!this.#selectedById.has(id)) void this.#removeSelection(generation, deferCleanup);
      else void generation.close(terminal ? "stopped" : "denied", deferCleanup);
    }
    void this.#drainRetirements().then(finish);
    return cleanup;
  }

  async #drainRetirements(): Promise<boolean> {
    // Resources acquired while the fence is draining can add bounded cleanup to the same join.
    while (this.#retirements.size) await Promise.all(this.#retirements);
    return !this.#cleanupFailed;
  }
}
