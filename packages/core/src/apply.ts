import { isParsedResolvedPlan, type ParsedResolvedPlan } from "@pylons/contracts";
import { bounded } from "./boundary.js";
import { CancellationSource } from "./cancellation.js";
import type { Coordinator, Fence } from "./coordinator.js";
import type { Observation } from "./observation.js";
import { applyCandidate, fencedApply } from "./reconciliation.js";
import type { Runtime, RuntimeOptions } from "./types.js";

type Apply = ReturnType<Runtime["apply"]>;

class ApplyEpoch {
  tail: Apply | undefined;
  readonly cancellation = new CancellationSource();
}

export class ApplyController {
  #epoch = new ApplyEpoch();

  constructor(
    readonly options: RuntimeOptions,
    readonly coordinator: Coordinator,
    readonly observation: Observation,
  ) {}

  apply(plan: ParsedResolvedPlan): Apply {
    if (this.coordinator.closed) return Promise.resolve(fencedApply(this.coordinator));
    const epoch = this.#epoch;
    const prior = epoch.tail ?? this.coordinator.revoked;
    let valid = false;
    // Reserve the FIFO position even for a rejected plan.
    const outcome = Promise.resolve().then(async (): Apply => {
      try {
        if (prior) {
          await bounded(
            async () => {
              await prior;
            },
            this.options.clock,
            undefined,
            epoch.cancellation,
          );
        }
        if (this.#epoch !== epoch || this.coordinator.closed) return fencedApply(this.coordinator);
        if (!valid) {
          this.observation.diagnose("plan-invalid");
          return this.#epoch === epoch ? { success: false, error: { code: "invalid-plan" } } : fencedApply(this.coordinator);
        }
        return await applyCandidate(
          { data: plan, evaluate: (request) => this.options.policy.evaluate(request) },
          this.coordinator,
          this.observation,
          epoch.cancellation,
        );
      } finally {
        if (epoch.tail === outcome) epoch.tail = undefined;
      }
    });
    epoch.tail = outcome;
    valid = isParsedResolvedPlan(plan) && plan.provenance.authorizationId === this.options.context.authorizationId;
    return outcome;
  }

  fence(): ReturnType<Fence> {
    const { cancellation } = this.#epoch;
    this.#epoch = new ApplyEpoch();
    return () => cancellation.cancel();
  }
}
