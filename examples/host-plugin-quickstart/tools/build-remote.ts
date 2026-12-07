import { buildArtifact } from "./build-artifact.js";

export async function buildRemote(entry: string, output: string, filename: string, container: string) {
  return buildArtifact({ entry, output, filename, container });
}

if (import.meta.main) {
  const [entry, output, filename, container, extra] = process.argv.slice(2);
  if (!entry || !output || !filename || !container || extra) {
    throw new Error("Usage: bun tools/build-remote.ts <author handler.ts> <new output directory> <remote.js> <MF global name>");
  }
  await buildRemote(entry, output, filename, container);
}
