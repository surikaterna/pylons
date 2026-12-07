import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { record } from "./protocol.ts";

export function compile(source: string, original: string) {
  const emitted = ts.transpileModule(source, {
    fileName: original,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, sourceMap: true, inlineSources: true },
    reportDiagnostics: true,
  });
  const issue = emitted.diagnostics?.find(({ category }) => category === ts.DiagnosticCategory.Error);
  if (issue) throw new Error(ts.flattenDiagnosticMessageText(issue.messageText, "\n"));
  const map: unknown = JSON.parse(emitted.sourceMapText ?? "null");
  if (!record(map)) throw new Error("missing TypeScript source map");
  const encoded = Buffer.from(JSON.stringify({ ...map, sources: [pathToFileURL(original).href] })).toString("base64");
  return `${emitted.outputText.replace(/^\/\/# sourceMappingURL=.*$/m, "")}\n//# sourceMappingURL=data:application/json;base64,${encoded}\n`;
}

export async function build(source: string, original: string, scratch: string) {
  const output = compile(source, original);
  const digest = createHash("sha256").update(output).digest("hex");
  const artifact = join(scratch, `${digest}.mjs`);
  try {
    await writeFile(artifact, output, { flag: "wx", mode: 0o400 });
  } catch (error) {
    if (!record(error) || error.code !== "EEXIST" || (await readFile(artifact, "utf8")) !== output) throw error;
  }
  return { digest, artifact };
}
