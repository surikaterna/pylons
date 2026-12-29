import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { cwd } from "node:process";
import { extract } from "../authoring/extract/index.ts";

assert(/^\/var\/tmp\/customer-refresh\.\w+\/experiments\/customer-workspace\/authoring$/.test(cwd()));
const { definition, bindings } = extract();
const entries = bindings
  .filter(({ extensionId }) => extensionId === "warmup")
  .map(({ artifactKey, capability, handler }) => {
    const key = JSON.stringify(artifactKey);
    const digest = createHash("sha256").update(readFileSync(handler.module)).digest("hex");
    return `[${key}, { digest: "${digest}", async load(trace) {
    const { ${handler.exportName}: run } = await import(${JSON.stringify(`.${handler.module}`)});
    return factory(${JSON.stringify(capability)}, guards[${key}], run, trace);
  }}]`;
  });
writeFileSync(
  "runtime/generated.ts",
  `import type { PluginDefinition } from "@pylons/contracts";
import { factory, type LocalArtifact } from "./adapter.ts";
import { guards } from "./guards.ts";
export const definition: PluginDefinition = ${JSON.stringify(definition)};
export const artifacts = new Map<string, LocalArtifact>([${entries.join(",\n")}]);
`,
  { flag: "wx" },
);
