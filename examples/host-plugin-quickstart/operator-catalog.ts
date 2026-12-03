import type { ArtifactBinding, DefinitionRef } from "@pylons/contracts";
import slugifyTitle from "./fixtures/slugify-title.package.json" with { type: "json" };
import titleTools from "./fixtures/title-tools.package.json" with { type: "json" };
import { localBinding } from "./mf-release.js";

export interface Approval {
  readonly definition: DefinitionRef;
  readonly bindings: readonly ArtifactBinding[];
}

export const packages: readonly unknown[] = [titleTools, slugifyTitle];
// Exact operator choices, not discovery rules.
export function localApprovals(origin: string): readonly Approval[] {
  return [
    { definition: { pluginId: "@pylons-demo/title-tools", definitionVersion: "1.0.0" }, bindings: [] },
    { definition: { pluginId: "@pylons-demo/slugify-title", definitionVersion: "2.0.0" }, bindings: [localBinding(origin)] },
  ];
}
