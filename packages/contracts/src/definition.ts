import type { JsonValue } from "./json.js";

// Object aliases preserve implicit index compatibility for JSON and record consumers.
export type DefinitionRef = {
  readonly pluginId: string;
  readonly definitionVersion: string;
};

export type Capability = {
  readonly capabilityId: string;
  readonly contractVersion: string;
};

export type Host = "server" | "browser" | "cli";

export type Dependency =
  | { readonly kind: "plugin"; readonly definition: DefinitionRef; readonly required: boolean }
  | { readonly kind: "capability"; readonly capability: Capability; readonly required: boolean };

export type Contribution = {
  readonly id: string;
  readonly kind: string;
  readonly required: boolean;
  readonly metadata: JsonValue;
  readonly provider?: Capability | undefined;
};

type Activation = { readonly kind: "startup" } | { readonly kind: "demand-capability"; readonly capability: Capability };

export type Extension = {
  readonly id: string;
  readonly artifactKey: string;
  readonly hosts: readonly Host[];
  readonly hostContractVersion: string;
  readonly provides: readonly Capability[];
  readonly activation: Activation;
  readonly dependencies: readonly Dependency[];
};

export type PluginDefinition = {
  readonly schemaVersion: 1;
  readonly identity: DefinitionRef & { readonly name: string };
  readonly contributions: readonly Contribution[];
  readonly extensions: readonly Extension[];
  readonly dependencies: readonly Dependency[];
  readonly configurationSchema?: JsonValue | undefined;
};
