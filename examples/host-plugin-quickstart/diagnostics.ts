import type { Diagnostic } from "@pylons/contracts";

type AppFinding =
  | "unapproved"
  | "unsupported-required-kind"
  | "incompatible-selection"
  | "wrong-point"
  | "missing-point-owner"
  | "duplicate-point-owner"
  | "unsupported-contract"
  | "provider-mismatch"
  | "duplicate-provider"
  | "duplicate-action";

export interface Finding {
  readonly code: AppFinding | Diagnostic["code"];
  readonly pluginId?: string;
  readonly contributionId?: string;
}
