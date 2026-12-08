import type { Cancellation, Capability, RuntimeSnapshot } from "@pylons/contracts";
import { CancellationSource } from "./cancellation.js";
import type { Candidate } from "./candidate.js";
import { Generation, type GenerationOwner } from "./generation.js";
import type { Observation } from "./observation.js";
import { type DispatchTarget, Readiness } from "./readiness.js";
import { type PreparedPlan, replaceConfiguration, sameExecutable, sameValues } from "./reconciliation.js";
import type { Selection } from "./selection.js";
import { capabilitySelections, type Memberships } from "./selectionplan.js";
import type { RuntimeLifecycle, RuntimeServices } from "./types.js";

type Cleanup = ReturnType<RuntimeLifecycle["shutdown"]>;
export type Fence = () => () => void;

export class Coordinator implements GenerationOwner {
  readonly lifetime = new CancellationSource();
  readonly generations = new Map<string, Generation>();
  #counter = 0;
  #plan: Candidate | undefined;
  #membership: Memberships = new Map();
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

  readiness(admission = this.admission): Readiness {
    return new Readiness(this.#membership, this.generations, this.options.hostCapabilities, () => this.admissionCurrent(admission));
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
    const block = this.#membership.get(selection.id)?.block;
    generation.setState(block ? "blocked" : selection.state, block);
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

  requiredReady(generation: Generation): boolean {
    const readiness = this.readiness();
    return readiness.required(generation) && readiness.valid();
  }

  async dependencies(generation: Generation, cancellation: Cancellation): Promise<boolean> {
    for (const id of this.#membership.get(generation.selection.id)?.required ?? []) {
      const dependency = this.generations.get(id);
      if (!dependency || !(await dependency.demand(cancellation)).success || !(await dependency.allowed()) || !dependency.ready()) return false;
    }
    return this.requiredReady(generation);
  }

  resolve(capability: Capability): Generation | undefined {
    if (!this.#admitting()) return undefined;
    const matches = capabilitySelections(capability, this.#membership);
    if (matches.length !== 1 || this.readiness().host(capability) !== undefined) return undefined;
    const selected = matches[0];
    return selected !== undefined ? this.generations.get(selected) : undefined;
  }

  securityReady(readiness: Readiness, security?: readonly (Generation | undefined)[]): boolean {
    return this.options.securityStartupCapabilities.every((capability, index) => {
      const owner = readiness.target(capability)?.owner;
      const activated = security?.[index];
      return !!owner && (!activated || owner === activated);
    });
  }

  #admissionRoots(target: DispatchTarget, admission: Cancellation): Generation[] | undefined {
    const readiness = this.readiness(admission);
    const pending = target.owner instanceof Generation ? [target.owner] : [];
    for (const capability of this.options.securityStartupCapabilities) {
      const security = readiness.target(capability);
      if (!security) return undefined;
      if (security.owner instanceof Generation) pending.push(security.owner);
    }
    return readiness.valid() ? pending : undefined;
  }

  async admit(target: DispatchTarget, cancellation: Cancellation): Promise<boolean> {
    const admission = this.admission;
    const pending = this.#admissionRoots(target, admission);
    if (!pending) return false;
    const seen = new Set<Generation>();
    while (pending.length > 0) {
      const generation = pending.pop();
      if (!generation || seen.has(generation)) continue;
      seen.add(generation);
      if (!(await generation.allowed(undefined, cancellation)) || cancellation.cancelled || !this.admissionCurrent(admission) || !generation.ready())
        return false;
      for (const id of this.#membership.get(generation.selection.id)?.required ?? []) {
        const dependency = this.generations.get(id);
        if (dependency) pending.push(dependency);
      }
    }
    return this.admissionCurrent(admission);
  }

  async apply({ plan, membership }: PreparedPlan, candidateCurrent: () => boolean): Promise<boolean> {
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
    this.#membership = membership;
    priorAdmission.cancel();
    await this.#retireSelections(plan.data.inventory.revision, current);
    for (const { selection } of membership.values()) {
      if (!current()) return false;
      await this.#applySelection(selection, current);
    }
    for (const [id, entry] of membership) {
      if (!entry.optionalMissing) continue;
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
      const membership = this.#membership.get(id);
      if (!membership) {
        cleanup.push(this.#removeSelection(generation));
        continue;
      }
      const { selection } = membership;
      if (!selection.eligible || membership.block) {
        generation.desiredRevision = revision;
        cleanup.push(generation.close(selection.eligible ? "blocked" : selection.state));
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
      if (this.owned(generation) && !this.#membership.has(id)) {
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
      const security = this.options.securityStartupCapabilities.map((capability) => this.resolve(capability));
      const startups = [...new Set([...selected, ...security.filter((value) => value !== undefined)])];
      const results = await Promise.all(startups.map((generation) => generation.demand(signal, true)));
      if (!results.every((result) => result.success) || !this.admissionCurrent(admission)) return blocked;
      // Security capabilities are verified as routes, not as extra generation roots.
      const readiness = this.readiness(admission);
      if (!selected.every((generation) => readiness.generation(generation)) || !this.securityReady(readiness, security) || !readiness.valid()) return blocked;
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
        .filter((generation) => this.#membership.has(generation.selection.id))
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
      return generation.ready();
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
      if (!this.#membership.has(id)) void this.#removeSelection(generation, deferCleanup);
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
