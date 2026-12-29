import { deepStrictEqual, ok } from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { cwd } from "node:process";
import { parseArtifactBinding } from "@pylons/contracts";
import { buildArtifact } from "../../../../build-artifact.ts";
import { extract } from "../extract/index.ts";
import { browserOptions, maximumBytes, pins } from "./operator.ts";

type Binding = ReturnType<typeof extract>["bindings"][number];

function generate({ extensionId, artifactKey, capability, handler }: Binding) {
  const entry = resolve(`artifacts/entries/${extensionId}.ts`);
  const key = JSON.stringify(artifactKey);
  writeFileSync(
    entry,
    `import { ${handler.exportName} as run } from ${JSON.stringify(`../.${handler.module}`)};
import { factory as adapt } from "../../runtime/adapter.ts";
import { guards } from "../../runtime/guards.ts";
declare global { var customerTrace: string[]; }
const trace = globalThis.customerTrace;
trace.push("evaluate " + ${key});
export const factory = adapt(${JSON.stringify(capability)}, guards[${key}], run, trace);
`,
    { flag: "wx" },
  );
  return entry;
}

async function closure(entry: string, handler: string) {
  const build = await Bun.build({ entrypoints: [entry], naming: "handler.js", target: "browser", minify: true, metafile: true });
  const [script] = build.outputs;
  ok(build.success && script && build.outputs.length === 1 && build.metafile);
  const expected = [entry, handler, "runtime/adapter.ts", "runtime/guards.ts", "../../../packages/contracts/src/snapshot.ts"];
  const inputs = Object.keys(build.metafile.inputs).map((path) => resolve(path));
  deepStrictEqual(inputs.sort(), expected.map((path) => resolve(path)).sort());
  console.log(handler, "pre-webpack inputs", JSON.stringify(inputs.map((path) => relative(cwd(), path))));
  const outputs = Object.values(build.metafile.outputs);
  deepStrictEqual(
    outputs.map(({ imports, exports }) => ({ imports, exports })),
    [{ imports: [], exports: ["factory"] }],
  );
  return Buffer.from(await script.arrayBuffer());
}

async function build(binding: Binding, container: string, digest: string) {
  const entry = generate(binding);
  const compiled = await closure(entry, binding.handler.module);
  const filename = `${container}.js`;
  const pin = Object.values(pins).find((item) => item.digest === digest);
  ok(pin);
  for (const round of ["release", "repeat"]) {
    const slugScratch = resolve(`artifacts/${round}/${container}`);
    mkdirSync(slugScratch, { recursive: true });
    const output = `${slugScratch}/public`;
    const start = performance.now();
    const artifact = await buildArtifact({ entry, output, filename, container, slugScratch });
    console.log(container, round, "buildArtifact ms", (performance.now() - start).toFixed(1));
    deepStrictEqual(readFileSync(`${slugScratch}/author-stage/handler.js`), compiled);
    const bytes = readFileSync(artifact);
    ok(bytes.length > 0 && bytes.length <= maximumBytes);
    deepStrictEqual({ bytes: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") }, pin);
  }
}

if (!/^\/var\/tmp\/customer-author\.\w+\/experiments\/customer-workspace\/authoring$/.test(cwd())) throw Error("use check.sh artifacts");
const { bindings, definition } = extract();
const options = browserOptions(definition, 8080, { write() {} });
const { mappings, diagnostics, ...policy } = options;
ok(JSON.stringify({ ...policy, mappings }).length <= options.limits.maximumMetadataCharacters);
for (const values of [
  mappings.map(({ container }) => container),
  mappings.map(({ binding }) => binding.locator),
  mappings.map(({ binding }) => binding.artifactKey),
  mappings.map(({ binding }) => binding.integrity.digest),
]) {
  deepStrictEqual(new Set(values).size, 4);
}
deepStrictEqual(new Set(mappings.map(({ binding }) => binding.artifactVersion)).size, 1);
mkdirSync("artifacts/entries");
for (const { binding, container } of mappings) {
  ok(parseArtifactBinding(binding).success);
  const descriptor = bindings.find((item) => item.artifactKey === binding.artifactKey);
  ok(descriptor && descriptor.extensionId === binding.extensionId);
  await build(descriptor, container, binding.integrity.digest);
}
console.log("Four isolated, repeatable Customer MF artifacts match operator pins");
