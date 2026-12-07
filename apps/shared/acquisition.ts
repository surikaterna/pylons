import type { Cancellation, Result } from "@pylons/contracts";
import type { CoreFailure, MetadataEntry, Runtime } from "@pylons/core";
import { type HttpPlanReadFailure, readHttpPlan } from "@pylons/source-http";
import type { Tenant } from "./domain.js";
import { type HostClock, Signal } from "./lifetime.js";
import type { metadataPorts } from "./source.js";
import { type SourceOutcome, sourceOperation } from "./source-outcomes.js";

type AcquisitionResult = Result<undefined, HttpPlanReadFailure | CoreFailure>;
interface Discovery {
  readonly result: AcquisitionResult;
  readonly metadata: readonly MetadataEntry[];
  readonly catalog: readonly boolean[];
}

export interface AcquisitionReceipt {
  readonly admit: (() => Cancellation | "pending" | undefined) | undefined;
  current(): boolean;
  response(): Discovery;
}

interface AppliedPlan {
  dispatch?: Signal;
}

interface Applications {
  pending: number;
  applied?: AppliedPlan;
}

function failure(code: "cancelled" | "unavailable"): AcquisitionResult {
  return { success: false, error: { code } };
}

function receipt(
  current: AcquisitionReceipt["current"],
  result: AcquisitionResult,
  metadata: Discovery["metadata"] = [],
  catalog: Discovery["catalog"] = [],
  admit?: AcquisitionReceipt["admit"],
): AcquisitionReceipt {
  return { admit, current, response: () => (current() ? { result, metadata, catalog } : { result: failure("cancelled"), metadata: [], catalog: [] }) };
}

export class MetadataAcquisition {
  private latest: Signal | undefined;
  private applications: Applications = { pending: 0 };

  constructor(
    private readonly scope: Tenant,
    private readonly ports: ReturnType<typeof metadataPorts>,
    private readonly clock: HostClock,
    private readonly capture: (outcomes: readonly SourceOutcome[]) => void,
  ) {}

  fence(): () => void {
    const { latest } = this;
    const dispatch = this.applications.applied?.dispatch;
    this.latest = undefined;
    this.applications = { pending: 0 };
    return () => {
      latest?.cancel();
      dispatch?.cancel();
    };
  }

  begin(runtime: Runtime, allowed: () => boolean, includeCatalog: boolean) {
    if (!allowed()) {
      const current = () => false;
      return { current, completed: Promise.resolve(receipt(current, failure("cancelled"))) };
    }
    const previous = this.latest;
    const signal = new Signal();
    this.latest = signal;
    const current = () => this.latest === signal && allowed();
    // Install and hand back the issuance guard before transport cancellation can reenter.
    const completed = Promise.resolve().then(() => {
      previous?.cancel();
      return this.acquire(runtime, signal, current, includeCatalog);
    });
    return { current, completed };
  }

  private async acquire(runtime: Runtime, signal: Signal, current: () => boolean, includeCatalog: boolean): Promise<AcquisitionReceipt> {
    if (!current()) return receipt(current, failure("cancelled"));

    const finish = sourceOperation(this.scope, "plan", this.clock);
    const started = this.clock.now();
    if (!current()) return receipt(current, failure("cancelled"));
    const plan = await readHttpPlan(this.ports.options, this.ports.context, signal);
    if (!current()) return receipt(current, failure("cancelled"));
    if (!plan.success) return this.failed(current, finish(plan.error.code), plan);
    const liveGrant = this.ports.accepts(started);
    if (!current()) return receipt(current, failure("cancelled"));
    if (!liveGrant) return this.failed(current, finish("unavailable"), failure("unavailable"));

    // No observers, callbacks or awaits between the final checks and Core entry.
    const { admit, applied } = this.apply(runtime, plan.data);
    const result = await applied;
    if (!current()) return receipt(current, failure("cancelled"));
    this.publish(current, [finish("ok")]);
    if (!current() || !result.success || !includeCatalog) return receipt(current, result);
    const metadata = runtime.metadata();
    const catalogStarted = this.clock.now();
    if (!current()) return receipt(current, failure("cancelled"));
    const entries = await Promise.all(metadata.map((entry) => this.readCatalog(entry, signal, current)));
    if (!current()) return receipt(current, failure("cancelled"));
    const catalogLive = this.ports.accepts(catalogStarted);
    if (!current()) return receipt(current, failure("cancelled"));
    const outcomes = entries.flatMap((entry): SourceOutcome[] =>
      entry ? [{ ...entry, code: entry.code === "ok" && !catalogLive ? "unavailable" : entry.code }] : [],
    );
    this.publish(current, outcomes);
    return receipt(
      current,
      result,
      metadata,
      outcomes.map(({ code }) => code === "ok"),
      admit,
    );
  }

  private apply(runtime: Runtime, plan: Parameters<Runtime["apply"]>[0]) {
    const applications = this.applications;
    const candidate: AppliedPlan = {};
    const incumbent = applications.applied;
    const dispatch = incumbent?.dispatch;
    // Suspend admission and retire already-issued dispatches without discarding the certification.
    applications.pending++;
    if (incumbent) delete incumbent.dispatch;
    const applied = this.settleApply(runtime, plan, applications, candidate);
    dispatch?.cancel();
    const admit: NonNullable<AcquisitionReceipt["admit"]> = () => {
      if (this.applications !== applications) return undefined;
      if (applications.pending) return "pending";
      if (applications.applied !== candidate) return undefined;
      candidate.dispatch ??= new Signal();
      return candidate.dispatch;
    };
    return { admit, applied };
  }

  private async settleApply(runtime: Runtime, plan: Parameters<Runtime["apply"]>[0], applications: Applications, candidate: AppliedPlan) {
    try {
      // Record every FIFO outcome, even when a newer read has superseded its response.
      const result = await runtime.apply(plan);
      if (result.success) applications.applied = candidate;
      else if (!beforeCommit(result.error.code)) delete applications.applied;
      return result;
    } catch (error) {
      delete applications.applied;
      throw error;
    } finally {
      applications.pending--;
    }
  }

  private async readCatalog(entry: MetadataEntry, signal: Signal, current: () => boolean): Promise<SourceOutcome | undefined> {
    if (!current()) return;
    const finish = sourceOperation(this.scope, "catalog", this.clock);
    const result = await this.ports.catalog.read(entry, signal);
    if (current()) return finish(result.success ? "ok" : result.error.code);
  }

  private failed(current: () => boolean, outcome: SourceOutcome, result: AcquisitionResult): AcquisitionReceipt {
    this.publish(current, [outcome]);
    return receipt(current, result);
  }

  private publish(current: () => boolean, outcomes: readonly SourceOutcome[]): void {
    if (outcomes.length && current()) this.capture(outcomes);
  }
}

function beforeCommit(code: CoreFailure["code"]): boolean {
  // Core returns these only from verification or preparation; fenced and unknown outcomes never restore.
  return code === "invalid-plan" || code === "timeout" || code === "unavailable";
}
