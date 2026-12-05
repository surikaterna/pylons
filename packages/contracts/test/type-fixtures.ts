import type {
  ActivationContext,
  AdmissionDecision,
  AdmissionRequest,
  ArtifactBinding,
  Cancellation,
  ConfigSideband,
  Contribution,
  InstallationInventory,
  JsonValue,
  PlanSource,
  PluginDefinition,
  PluginFactory,
  ResolvedPlan,
  RuntimeState,
} from "../src/index.js";
import { binding, config, definition, inventory, plan } from "./fixtures.js";

export const positiveDefinition: PluginDefinition = definition();
export const positiveBinding: ArtifactBinding = binding;
export const positiveConfig: ConfigSideband = config();
export const positivePlan: ResolvedPlan = plan();
export const positiveInventory: InstallationInventory = inventory();
export const externalDenial: AdmissionDecision = { kind: "deny", code: "expired" };
export const states: readonly RuntimeState[] = [
  "absent",
  "disabled",
  "denied",
  "unsupported",
  "blocked",
  "loading",
  "activating",
  "ready",
  "failed",
  "stopped",
  "declaration-only",
  "restart-required",
];

// @ts-expect-error canonical metadata must be JSON, not executable
export const executableMetadata: JsonValue = () => 1;
// @ts-expect-error required is an explicit obligation, not an optional default
export const missingRequired: Contribution = { id: "x", kind: "example:x", metadata: {} };
// @ts-expect-error schema version is the literal 1
export const wrongSchema: PluginDefinition = { ...definition(), schemaVersion: 2 };
// @ts-expect-error plan schema version is the literal 3
export const oldPlan: ResolvedPlan = { ...plan(), schemaVersion: 2 };
// @ts-expect-error inventory schema version is the literal 3
export const oldInventory: InstallationInventory = { ...inventory(), schemaVersion: 2 };
// @ts-expect-error no public legacy deadline type
export type LegacyValidity = import("../src/index.js").Validity;
// @ts-expect-error config schema version stays at 2
export const wrongConfig: ConfigSideband = { ...config(), schemaVersion: 3 };
// @ts-expect-error no legacy displayName on canonical envelope
export const legacyDrift: PluginDefinition = { ...definition(), displayName: "legacy" };
// @ts-expect-error invocation identity cannot be captured from activation
export const capturedIdentity = (context: ActivationContext) => context.principal;
// @ts-expect-error cancellation exposes no host AbortSignal
export const ambientCancellation = (cancellation: Cancellation) => cancellation.signal;
// @ts-expect-error loader/factory returns typed activation errors, never an arbitrary object
export const badFactory: PluginFactory = { activate: async () => ({ success: false, error: { code: "arbitrary" } }) };

export function readonlyConfig(value: ConfigSideband): void {
  // @ts-expect-error config has no public routing identity
  value.scope;
  // @ts-expect-error revision is immutable
  value.revision = "other";
}

export async function readonlySourceSnapshot(source: PlanSource, cancellation: Cancellation): Promise<ResolvedPlan | undefined> {
  const result = await source.read({ authorizationId: "verified" }, cancellation);
  if (!result.success) return undefined;
  // @ts-expect-error no embedded validity on the plan or inventory
  result.data.inventory.validity;
  // @ts-expect-error source success exposes deeply readonly plan records
  result.data.provenance.revision = "other";
  // @ts-expect-error source success exposes readonly installation arrays
  result.data.inventory.installations.pop();
  return result.data;
}

// @ts-expect-error source success cannot return arbitrary untyped content
export const badSource: PlanSource = { read: async () => ({ success: true, data: {} }) };
// @ts-expect-error admission receives no wire validity metadata
export const admissionValidity = (request: AdmissionRequest) => request.validity;
