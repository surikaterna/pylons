import { dirname, join, resolve } from "node:path";
import { buildTitle } from "../build-author.js";

export async function buildRemote(entry: string, output: string, filename: string, container: string) {
  // Keep the revision-size harness interface, but never bundle an unchecked entry.
  if (resolve(entry) !== join(import.meta.dir, "../author/title-case/handler.ts") || filename !== "title-case.js" || container !== "example_title_case") {
    throw new Error("Expected the title-case release profile");
  }
  const { artifact } = await buildTitle(dirname(resolve(output)), "title-case", output);
  return artifact;
}

if (import.meta.main) {
  const [entry, output, filename, container, extra] = process.argv.slice(2);
  if (!entry || !output || !filename || !container || extra) {
    throw new Error("Usage: bun tools/build-remote.ts <author handler.ts> <new output directory> <remote.js> <MF global name>");
  }
  await buildRemote(entry, output, filename, container);
}
