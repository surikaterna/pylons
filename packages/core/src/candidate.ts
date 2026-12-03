import type { AdmissionPolicy, AdmissionRequest, ResolvedPlan } from "@pylons/contracts";

export type SelectionRequest = Omit<AdmissionRequest, "validity">;
export type EvaluateSelection = (request: SelectionRequest) => ReturnType<AdmissionPolicy["evaluate"]>;

export interface PlanData {
  readonly inventory: Pick<ResolvedPlan["inventory"], "revision" | "installations">;
  readonly definitions: ResolvedPlan["definitions"];
  readonly configs: ResolvedPlan["configs"];
}

export interface Candidate {
  readonly data: PlanData;
  readonly evaluate: EvaluateSelection;
  valid(): boolean;
}
