import type { Cancellation, ConfigReplacement, JsonValue } from "@pylons/contracts";
import { type Boundary, bounded } from "./boundary.js";
import type { Candidate } from "./candidate.js";
import { bindingKey } from "./compatibility.js";
import type { Coordinator } from "./coordinator.js";
import type { Generation } from "./generation.js";
import type { Observation } from "./observation.js";
import { type Selection, selectPlan } from "./selection.js";
import { buildSelectedPlan, type SelectedPlan } from "./selectionplan.js";
import type { Runtime, RuntimeServices } from "./types.js";

export interface PreparedPlan {
  readonly plan: Candidate;
  readonly selections: readonly Selection[];
  readonly graph: SelectedPlan;
}

export async function preparePlan(
  plan: Candidate,
  options: RuntimeServices,
  observation: Observation,
  cancellation: Cancellation,
): Promise<Boundary<PreparedPlan>> {
  try {
    if (cancellation.cancelled) return { kind: "cancelled" };
    const selections = await selectPlan(plan, options, observation, cancellation);
    if (selections.kind !== "value") return selections;
    if (cancellation.cancelled) return { kind: "cancelled" };
    const graph = buildSelectedPlan(selections.value, options.hostCapabilities, cancellation);
    return cancellation.cancelled ? { kind: "cancelled" } : { kind: "value", value: { plan, selections: selections.value, graph } };
  } catch {
    return { kind: "failed" };
  }
}

type ApplyOutcome = Awaited<ReturnType<Runtime["apply"]>>;

export function fencedApply(coordinator: Coordinator): ApplyOutcome {
  return { success: false, error: { code: coordinator.closed ? "closed" : "cancelled" } };
}

export async function applyCandidate(
  candidate: Candidate,
  coordinator: Coordinator,
  observation: Observation,
  cancellation: Cancellation,
): Promise<ApplyOutcome> {
  const current = () => !coordinator.closed && !cancellation.cancelled;
  if (!current()) return fencedApply(coordinator);
  const prepared = await preparePlan(candidate, coordinator.options, observation, cancellation);
  if (!current()) return fencedApply(coordinator);
  if (prepared.kind !== "value") return { success: false, error: { code: prepared.kind === "failed" ? "unavailable" : prepared.kind } };
  const applied = await coordinator.apply(prepared.value, current);
  return applied && current() ? { success: true, data: undefined } : fencedApply(coordinator);
}

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    record(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
}

export function sameExecutable(left: Selection, right: Selection): boolean {
  const approval = (selection: Selection) => selection.binding && bindingKey(selection.binding);
  return approval(left) === approval(right) && canonical(left.definition) === canonical(right.definition);
}

function jsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function equalValues(left: JsonValue | undefined, right: JsonValue | undefined): boolean {
  // Normalized configuration is bounded, immutable JSON; compare without losing signed zero to serialization.
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (jsonArray(left)) return jsonArray(right) && left.length === right.length && left.every((value, index) => equalValues(value, right[index]));
  if (jsonArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && equalValues(left[key], right[key]));
}

export function sameValues(left: Selection, right: Selection): boolean {
  return equalValues(left.configuration.values, right.configuration.values);
}

export async function replaceConfiguration(
  generation: Generation,
  candidate: Selection,
  revision: string,
  options: RuntimeServices,
  observation: Observation,
  candidateCurrent: () => boolean,
): Promise<void> {
  generation.replacing = true;
  const result = await bounded(
    async (): Promise<ConfigReplacement["kind"]> => {
      const instance = generation.instance;
      const replace = instance?.replaceConfiguration;
      if (generation.closed || !candidateCurrent()) return "failed";
      if (!replace) return "restart-required";
      const outcome = await replace.call(instance, candidate.configuration, generation.lifetime);
      return outcome.kind === "applied" && outcome.appliedRevision !== revision ? "failed" : outcome.kind;
    },
    options.clock,
    options.bounds.replacement,
    generation.lifetime,
  );
  if (!candidateCurrent() || generation.closed) return;
  if (!(await generation.allowed(candidate)) || !candidateCurrent()) {
    if (candidateCurrent()) await generation.close();
    return;
  }
  if (result.kind === "value" && result.value === "applied") {
    generation.selection = candidate;
    generation.appliedRevision = revision;
    generation.replacing = false;
    generation.setState("ready");
    return;
  }
  generation.replacing = false;
  const restart = result.kind === "value" && result.value === "restart-required";
  await generation.close(restart ? "restart-required" : "failed");
  if (candidateCurrent()) observation.diagnose(restart ? "restart-required" : "activation-failed");
}
