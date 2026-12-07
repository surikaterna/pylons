import type {
  AdmissionPolicy,
  ArtifactBinding,
  ArtifactLoader,
  Cancellation,
  Capability,
  Clock,
  Contribution,
  DefinitionRef,
  DiagnosticSink,
  Event,
  Host,
  InvocationContext,
  InvocationFailure,
  JsonValue,
  ParsedResolvedPlan,
  Provider,
  Result,
  RuntimeObserver,
  RuntimeSnapshot,
  VerifiedContext,
} from "@pylons/contracts";

export interface Bounds {
  readonly policy: number;
  readonly load: number;
  readonly activation: number;
  readonly invocation: number;
  readonly replacement: number;
  readonly cleanup: number;
}

export interface HostCapability {
  /** Copied at runtime construction. */
  readonly capability: Capability;
  /** The provider and its invoke method are bound at runtime construction. */
  readonly provider: Provider;
  /** Bound at construction. Synchronously read established state without changing routing or readiness. */
  isReady(): boolean;
}

export interface VersionRequest {
  readonly definition: DefinitionRef;
  readonly extensionId: string;
  readonly host: Host;
  readonly binding: ArtifactBinding;
}

export interface VersionOwnership {
  reserve(request: VersionRequest): boolean;
}

export interface RuntimeOptions {
  readonly context: VerifiedContext;
  readonly host: Host;
  readonly hostContractVersion: string;
  readonly loader: ArtifactLoader;
  readonly policy: AdmissionPolicy;
  readonly clock: Clock;
  readonly observer: RuntimeObserver;
  readonly diagnostics: DiagnosticSink;
  readonly bounds: Bounds;
  readonly supportedContributionKinds: readonly string[];
  readonly securityStartupCapabilities: readonly Capability[];
  readonly hostCapabilities: readonly HostCapability[];
  readonly versionOwnership: VersionOwnership;
}

export type RuntimeServices = Omit<RuntimeOptions, "policy" | "bounds"> & {
  readonly bounds: Omit<Bounds, "invocation">;
};

export interface CoreFailure {
  readonly code: "closed" | "cancelled" | "timeout" | "invalid-plan" | "unavailable" | "blocked" | "restart-required" | "provider-not-ready";
}

export interface MetadataEntry {
  readonly pluginId: string;
  readonly definitionVersion: string;
  readonly contributions: readonly Contribution[];
}

export interface RuntimeLifecycle {
  readonly onState: Event<RuntimeSnapshot>;
  metadata(): readonly MetadataEntry[];
  startup(): Promise<Result<undefined, CoreFailure>>;
  demand(capability: Capability, cancellation: Cancellation): Promise<Result<undefined, CoreFailure>>;
  invoke(capability: Capability, input: JsonValue, context: InvocationContext): Promise<Result<JsonValue, InvocationFailure>>;
  snapshots(): readonly RuntimeSnapshot[];
  revoke(): ReturnType<RuntimeLifecycle["shutdown"]>;
  shutdown(): Promise<Result<undefined, { readonly code: "cleanup-failed" }>>;
}

export interface Runtime extends RuntimeLifecycle {
  /**
   * Apply a trusted, deeply immutable plan in call order. Parse untyped ingress
   * with Contracts before handing it to Core. Each call has its own outcome.
   */
  apply(plan: ParsedResolvedPlan): Promise<Result<undefined, CoreFailure>>;
}
