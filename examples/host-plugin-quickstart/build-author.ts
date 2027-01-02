import { constants, copyFile, mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as ts from "typescript";
import { buildArtifact } from "./tools/build-artifact.js";
import { compileTitle } from "./tools/title-declaration.js";

// Specialize the same typed dev adapter at module scope for the single-service MF release.
// This keeps the reviewed slug bytes stable without maintaining a second provider.
async function adapter(fn: string, contract: string) {
  const path = join(import.meta.dir, "author/providers.ts");
  const file = ts.createSourceFile(path, await Bun.file(path).text(), ts.ScriptTarget.ES2022, true);
  const [failure, action] = file.statements.filter(ts.isFunctionDeclaration);
  const statements = action?.body?.statements;
  const provider = statements?.[0];
  const result = statements?.[1];
  if (
    failure?.name?.text !== "failure" ||
    action?.name?.text !== "defineAction" ||
    statements?.length !== 2 ||
    !provider ||
    !result ||
    !ts.isReturnStatement(result) ||
    !result.expression
  ) {
    throw new Error("Expected the single title adapter returning a factory");
  }
  return `import { ${contract} as contract } from "./contract.js";
import { ${fn} as run } from "./${fn}.js";
import pkg from "./package.json" with { type: "json" };
${failure.getText()}
${provider.getText()}
export const factory: PluginFactory = ${result.expression.getText()};`;
}

async function stageInput(author: string, directory: string, name: string, target: string) {
  const file = await open(join(author, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 32768) throw new Error(`Expected bounded regular source: ${name}`);
    const buffer = Buffer.alloc(32769);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead !== stat.size) throw new Error(`Incomplete source: ${name}`);
    await writeFile(join(directory, target), buffer.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

export function buildAuthor(scratch: string) {
  return buildTitle(scratch, "slugify-title", join(scratch, "artifact"));
}

export async function buildTitle(scratch: string, name: "slugify-title" | "title-case", output: string) {
  const slug = name === "slugify-title";
  const author = join(import.meta.dir, "author", name);
  const fn = slug ? "generateSlug" : "convertTitle";
  const directory = await mkdtemp(join(scratch, `${name}-`));
  try {
    await stageInput(author, directory, "plugin.ts.in", "plugin.ts");
    await stageInput(author, directory, `${fn}.ts`, `${fn}.ts`);
    const { declaration, source } = compileTitle(directory, name);
    const stage = join(directory, "author", name);
    await mkdir(stage, { recursive: true });
    await writeFile(join(stage, `${fn}.ts`), source);
    await writeFile(join(stage, "package.json"), JSON.stringify(declaration));
    await writeFile(join(stage, "handler.ts"), await adapter(fn, slug ? "slugContract" : "contract"));
    await copyFile(join(author, "contract.ts"), join(stage, "contract.ts"));
    await copyFile(join(import.meta.dir, "title-contract.ts"), join(directory, "title-contract.ts"));
    const artifact = await buildArtifact({
      entry: join(stage, "handler.ts"),
      output,
      filename: `${name}.js`,
      container: slug ? "example_slugify_title" : "example_title_case",
      ...(slug ? { slugScratch: scratch } : {}),
    });
    return { artifact, declaration };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
