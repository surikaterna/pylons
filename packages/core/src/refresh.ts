import type { Disposable, Result } from "@pylons/contracts";
import { bounded } from "./boundary.js";
import { CancellationSource } from "./cancellation.js";
import type { Candidate } from "./candidate.js";
import type { Coordinator } from "./coordinator.js";
import type { Observation } from "./observation.js";
import { selectPlan } from "./selection.js";
import type { CoreFailure, RuntimeOptions } from "./types.js";
import { expiry, validPlan } from "./validity.js";

type Outcome = Result<undefined, CoreFailure>;

export class RefreshController {
  private requested = 0;
  private running: Promise<Outcome> | undefined;
  private readonly cancellation = new CancellationSource();
  private timer: Disposable | undefined;
  private readonly hint: Disposable | undefined;

  constructor(
    private readonly options: RuntimeOptions,
    private readonly coordinator: Coordinator,
    private readonly observation: Observation,
  ) {
    this.hint = options.source.onInvalidation?.(() => void this.refresh());
  }

  refresh(): Promise<Outcome> {
    if (this.coordinator.closed) return Promise.resolve({ success: false, error: { code: "closed" } });
    this.requested++;
    this.running ??= this.drain().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async drain(): Promise<Outcome> {
    let token = this.requested;
    let result = await this.read(token);
    while (!this.coordinator.closed && token !== this.requested) {
      token = this.requested;
      result = await this.read(token);
    }
    return result;
  }

  private async read(token: number): Promise<Outcome> {
    const read = await bounded(
      () => this.options.source.read(this.options.context, this.cancellation),
      this.options.clock,
      this.options.bounds.source,
      this.cancellation,
    );
    if (this.coordinator.closed) return { success: false, error: { code: "closed" } };
    if (read.kind === "value" && !read.value.success && read.value.error.code === "unauthorized") this.coordinator.revoke();
    if (token !== this.requested) return { success: false, error: { code: "cancelled" } };
    if (read.kind !== "value" || !read.value.success) {
      this.observation.diagnose("source-unavailable");
      return { success: false, error: { code: read.kind === "timeout" ? "timeout" : "unavailable" } };
    }
    const data = read.value.data;
    if (!validPlan(data, this.options.context, this.options.clock.now())) {
      this.observation.diagnose("plan-invalid");
      return { success: false, error: { code: "invalid-plan" } };
    }
    const plan: Candidate = {
      data,
      valid: () => validPlan(data, this.options.context, this.options.clock.now()),
      evaluate: (request) => this.options.policy.evaluate({ ...request, validity: data.inventory.validity }),
    };
    const current = () => plan.valid() && token === this.requested && !this.coordinator.closed;
    const selections = await selectPlan(plan, this.options, this.observation, this.cancellation);
    const applied = await this.coordinator.apply(plan, selections, current, () => this.scheduleExpiry(plan, expiry(data)));
    if (this.coordinator.closed) return { success: false, error: { code: "closed" } };
    return applied ? { success: true, data: undefined } : { success: false, error: { code: "cancelled" } };
  }

  private scheduleExpiry(plan: Candidate, deadline: number): void {
    this.timer?.dispose();
    if (this.coordinator.closed) return;
    const timer = this.options.clock.schedule(Math.max(0, deadline - this.options.clock.now()), () => this.coordinator.expire(plan));
    if (this.coordinator.closed) timer.dispose();
    else this.timer = timer;
  }

  close(): void {
    this.cancellation.cancel();
    this.hint?.dispose();
    this.timer?.dispose();
  }
}
