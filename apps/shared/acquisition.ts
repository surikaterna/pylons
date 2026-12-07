import type { Result } from "@pylons/contracts";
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
  current(): boolean;
  response(): Discovery;
}

function failure(code: "cancelled" | "unavailable"): AcquisitionResult {
  return { success: false, error: { code } };
}

function receipt(
  current: AcquisitionReceipt["current"],
  result: AcquisitionResult,
  metadata: Discovery["metadata"] = [],
  catalog: Discovery["catalog"] = [],
): AcquisitionReceipt {
  return { current, response: () => (current() ? { result, metadata, catalog } : { result: failure("cancelled"), metadata: [], catalog: [] }) };
}

export class MetadataAcquisition {
  private latest: Signal | undefined;

  constructor(
    private readonly scope: Tenant,
    private readonly ports: ReturnType<typeof metadataPorts>,
    private readonly clock: HostClock,
    private readonly capture: (outcomes: readonly SourceOutcome[]) => void,
  ) {}

  fence(): Signal | undefined {
    const previous = this.latest;
    this.latest = undefined;
    return previous;
  }

  async acquire(runtime: Runtime, allowed: () => boolean, includeCatalog: boolean): Promise<AcquisitionReceipt> {
    if (!allowed()) return receipt(() => false, failure("cancelled"));
    const previous = this.latest;
    const signal = new Signal();
    this.latest = signal;
    const current = () => this.latest === signal && allowed();
    previous?.cancel();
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
    const result = await runtime.apply(plan.data);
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
    );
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
