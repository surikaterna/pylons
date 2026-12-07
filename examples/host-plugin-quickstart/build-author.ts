import { join } from "node:path";
import { buildArtifact } from "./tools/build-artifact.js";

export async function buildAuthor(scratch: string): Promise<string> {
  return buildArtifact({
    entry: join(import.meta.dir, "author/slugify-title/handler.ts"),
    output: join(scratch, "artifact"),
    filename: "slugify-title.js",
    container: "example_slugify_title",
    slugScratch: scratch,
  });
}
