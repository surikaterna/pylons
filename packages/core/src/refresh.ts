import type { Disposable, ResolvedPlan, Result, VerifiedContext } from "@pylons/contracts";
import { bounded } from "./boundary.js";
import { CancellationSource } from "./cancellation.js";
import type { Candidate } from "./candidate.js";
import type { Coordinator } from "./coordinator.js";
import type { Observation } from "./observation.js";
import { preparePlan } from "./reconciliation.js";
import type { CoreFailure, Runtime, RuntimeOptions } from "./types.js";

type Outcome = Result<undefined, CoreFailure>;

class ReadEpoch {
  requested = 0;
  running: Promise<Outcome> | undefined;
  recovering = false;
  readonly cancellation = new CancellationSource();
}

export class RefreshController {
  #epoch = new ReadEpoch();
  readonly #hint: Disposable | undefined;

  readonly #options: RuntimeOptions;
  readonly #coordinator: Coordinator;
  readonly #observation: Observation;
  readonly #revoke: Runtime["revoke"];

  constructor(options: RuntimeOptions, coordinator: Coordinator, observation: Observation, revoke: Runtime["revoke"]) {
    this.#options = options;
    this.#coordinator = coordinator;
    this.#observation = observation;
    this.#revoke = revoke;
    this.#hint = options.source.onInvalidation?.(() => {
      if (!this.#coordinator.revoked && !this.#epoch.recovering) void this.refresh();
    });
  }

  refresh(): Promise<Outcome> {
    if (this.#coordinator.closed) return Promise.resolve({ success: false, error: { code: "closed" } });
    const epoch = this.#epoch;
    const retirement = this.#coordinator.revoked;
    epoch.recovering ||= !!retirement;
    const token = ++epoch.requested;
    epoch.running ??= Promise.resolve().then(async () => {
      if (retirement) await retirement;
      return this.#drain(epoch, token);
    });
    return epoch.running;
  }

  async #drain(epoch: ReadEpoch, token: number): Promise<Outcome> {
    try {
      let result = await this.#read(epoch, token);
      while (this.#epoch === epoch && !this.#coordinator.closed && token !== epoch.requested) {
        token = epoch.requested;
        result = await this.#read(epoch, token);
      }
      return result.success && this.#epoch !== epoch ? this.#stale() : result;
    } finally {
      epoch.running = undefined;
      epoch.recovering = false;
    }
  }

  #stale(): Outcome {
    return { success: false, error: { code: this.#coordinator.closed ? "closed" : "cancelled" } };
  }

  async #read(epoch: ReadEpoch, token: number): Promise<Outcome> {
    const current = () => this.#epoch === epoch && !this.#coordinator.closed;
    if (!current()) return this.#stale();
    const { cancellation } = epoch;
    const read = await bounded(
      () => this.#options.source.read(this.#options.context, cancellation),
      this.#options.clock,
      this.#options.bounds.source,
      cancellation,
    );
    if (!current()) return this.#stale();
    if (read.kind === "value" && !read.value.success && read.value.error.code === "unauthorized") {
      await this.#revoke();
      return this.#coordinator.closed ? this.#stale() : { success: false, error: { code: "unavailable" } };
    }
    if (token !== epoch.requested) return this.#stale();
    if (read.kind !== "value" || !read.value.success) {
      if (read.kind === "value" && !read.value.success && read.value.error.code === "invalid-plan") return this.#invalidPlan();
      this.#observation.diagnose("source-unavailable");
      return { success: false, error: { code: read.kind === "timeout" ? "timeout" : "unavailable" } };
    }
    const data = read.value.data;
    if (!matchesContext(data, this.#options.context)) return this.#invalidPlan();
    const plan: Candidate = { data, evaluate: (request) => this.#options.policy.evaluate(request) };
    const prepared = await preparePlan(plan, this.#options, this.#observation, cancellation);
    if (!current()) return this.#stale();
    if (prepared.kind !== "value") {
      return { success: false, error: { code: prepared.kind === "failed" ? "unavailable" : prepared.kind } };
    }
    const applied = await this.#coordinator.apply(prepared.value, () => current() && token === epoch.requested);
    return applied && current() ? { success: true, data: undefined } : this.#stale();
  }

  #invalidPlan(): Outcome {
    this.#observation.diagnose("plan-invalid");
    return { success: false, error: { code: "invalid-plan" } };
  }

  fence(): () => void {
    const { cancellation } = this.#epoch;
    this.#epoch = new ReadEpoch();
    return () => cancellation.cancel();
  }

  close(): void {
    try {
      this.#hint?.dispose();
    } catch {
      // Disposing a source hint cannot undo a terminal fence.
    }
  }
}

function matchesContext(plan: ResolvedPlan, context: VerifiedContext): boolean {
  const { provenance, inventory } = plan;
  return provenance.sourceId.length > 0 && provenance.revision === inventory.revision && provenance.authorizationId === context.authorizationId;
}
