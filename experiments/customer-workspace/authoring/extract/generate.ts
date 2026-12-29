import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { cwd } from "node:process";
import { extract } from "./index.ts";

if (!/^\/var\/tmp\/customer-author\.\w+\/experiments\/customer-workspace\/authoring$/.test(cwd())) throw Error("use check.sh runtime");
const { definition, bindings } = extract();
const entries = bindings.map(({ artifactKey, capability, handler }) => {
  const key = JSON.stringify(artifactKey);
  const source = JSON.stringify(`.${handler.module}`);
  const digest = createHash("sha256").update(readFileSync(handler.module)).digest("hex");
  // Observe actual module evaluation independently of loader requests, only after extraction.
  appendFileSync(handler.module, `\nimport { evaluated } from "./runtime/trace.ts";\nevaluated.push(${key});\n`);
  return `[${key}, { digest: "${digest}", async load(trace) {
    const { ${handler.exportName}: run } = await import(${source});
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
