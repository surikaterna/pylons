import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { PluginFactory } from "@pylons/contracts";
import ts from "typescript";
import { type Artifact, capability } from "./provider.ts";
import { readRename } from "./request.ts";

export class UnmappedSourceError extends Error {}

function compile(original: string, source: string) {
  const options: ts.CompilerOptions = {
    strict: true,
    types: [],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    allowImportingTsExtensions: true,
    rewriteRelativeImportExtensions: true,
    sourceMap: true,
    inlineSources: true,
  };
  // Compile the observed snapshot even if another save lands during staging.
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  host.readFile = (path) => (path === original ? source : read(path));
  const program = ts.createProgram([original], options, host);
  const file = program.getSourceFile(original);
  if (!file) throw Error("missing provider source");
  const issue = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)][0];
  if (issue) throw Error(`compile TS${issue.code}: ${ts.flattenDiagnosticMessageText(issue.messageText, "\n")}`);
  let js = "";
  let map: unknown;
  const result = program.emit(file, (name, text) => {
    if (name.endsWith(".map")) map = JSON.parse(text);
    if (name.endsWith(".js")) js = text;
  });
  if (result.emitSkipped || !js || !map || typeof map !== "object" || !("mappings" in map) || typeof map.mappings !== "string") {
    throw Error("missing mapped output");
  }
  // Empty and type-only edits can emit a valid map with no executable positions.
  if (map.mappings === "") throw new UnmappedSourceError("missing mapped output");
  const encoded = Buffer.from(JSON.stringify({ ...map, sources: [pathToFileURL(original).href] })).toString("base64");
  return js.replace(/^\/\/# sourceMappingURL=.*$/m, `//# sourceMappingURL=data:application/json;base64,${encoded}`);
}

function isFactory(value: unknown): value is PluginFactory {
  return !!value && typeof value === "object" && "activate" in value && typeof value.activate === "function";
}

export async function build(original: string, trace: string[], source: string): Promise<Artifact> {
  const output = compile(original, source);
  const digest = createHash("sha256").update(output).digest("hex");
  const path = join(dirname(original), `${digest}.mjs`);
  const locator = pathToFileURL(path).href;
  try {
    await writeFile(path, output, { flag: "wx", mode: 0o400 });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST") || (await readFile(path, "utf8")) !== output) throw error;
  }
  return {
    digest,
    locator,
    loader: {
      async load({ binding }) {
        const actual = createHash("sha256")
          .update(await readFile(path))
          .digest("hex");
        if (binding.locator !== locator || binding.integrity.digest !== actual) return { success: false, error: { code: "integrity-mismatch" } };
        const module: unknown = await import(locator);
        const make = module && typeof module === "object" && "factoryFor" in module ? module.factoryFor : undefined;
        const factory: unknown = typeof make === "function" ? make(capability, readRename, trace) : undefined;
        if (!isFactory(factory)) return { success: false, error: { code: "invalid-factory" } };
        return { success: true, data: factory };
      },
    },
  };
}
