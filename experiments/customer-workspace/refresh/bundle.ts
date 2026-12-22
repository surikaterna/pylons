import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { cwd } from "node:process";
import { build } from "esbuild";

assert(/^\/var\/tmp\/customer-refresh\.\w+$/.test(cwd()));
const scope = "experiments/customer-workspace/refresh";
const { metafile, outputFiles } = await build({
  entryPoints: [`${scope}/services.ts`],
  tsconfig: `${scope}/tsconfig.json`,
  bundle: true,
  format: "esm",
  platform: "browser",
  jsx: "automatic",
  external: ["react", "react-dom"],
  metafile: true,
  write: false,
});
for (const input of Object.keys(metafile.inputs)) {
  assert(
    ["services", "router", "candidate"].some((name) => input === `${scope}/${name}.ts`) ||
      /^(?:packages\/(?:core|contracts)\/src|experiments\/customer-workspace\/(?:authoring\/(?!extract\/)|composition\/))/.test(input),
    input,
  );
}
for (const output of Object.values(metafile.outputs)) {
  for (const { path } of output.imports) assert(["react", "react/jsx-runtime", "react-dom", "react-dom/client"].includes(path), path);
}
const [bundle] = outputFiles;
assert(bundle && outputFiles.length === 1);
writeFileSync("fixture/services.js", bundle.contents, { flag: "wx" });
