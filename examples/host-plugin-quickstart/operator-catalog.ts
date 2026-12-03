import type { ArtifactBinding, DefinitionRef } from "@pylons/contracts";
import slugifyTitle from "./fixtures/slugify-title.package.json" with { type: "json" };
import titleTools from "./fixtures/title-tools.package.json" with { type: "json" };

export interface Approval {
  readonly definition: DefinitionRef;
  readonly bindings: readonly ArtifactBinding[];
}

export const packages: readonly unknown[] = [titleTools, slugifyTitle];
export const artifactPath = "/artifacts/slugify-title.js";

// Exact operator choices, not discovery rules. The locator is intentionally unserved.
export const approvals: readonly Approval[] = [
  { definition: { pluginId: "@pylons-demo/title-tools", definitionVersion: "1.0.0" }, bindings: [] },
  {
    definition: { pluginId: "@pylons-demo/slugify-title", definitionVersion: "2.0.0" },
    bindings: [
      {
        extensionId: "provider",
        artifactKey: "factory",
        artifactVersion: "2.0.0",
        locator: artifactPath,
        loaderId: "unserved-cold-fixture",
        integrity: { algorithm: "sha256", digest: "f4fd9531e903d3c1ed51bb096e80eeb430d40f0de7f552ae0191b800cfa71425" },
      },
    ],
  },
];
