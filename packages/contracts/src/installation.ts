import type { DefinitionRef } from "./definition.js";
import type { JsonValue } from "./json.js";

export type Scope = { readonly hostId: string; readonly tenantId: string };
export type Validity = { readonly freshUntil: number; readonly authorizedUntil: number };
export type ArtifactBinding = {
  readonly extensionId: string;
  readonly artifactKey: string;
  readonly artifactVersion: string;
  readonly locator: string;
  readonly integrity: { readonly algorithm: "sha256"; readonly digest: string };
  readonly loaderId: string;
};
export type Installation = {
  readonly definition: DefinitionRef;
  readonly enabled: boolean;
  readonly selectedExtensions: readonly string[];
  readonly operatorBindings: readonly ArtifactBinding[];
};
export type InstallationInventory = {
  readonly schemaVersion: 1;
  readonly scope: Scope;
  readonly revision: string;
  readonly validity: Validity;
  readonly installations: readonly Installation[];
};
export type ConfigSideband = {
  readonly schemaVersion: 1;
  readonly scope: Scope;
  readonly revision: string;
  readonly definition: DefinitionRef;
  readonly values: JsonValue;
};
