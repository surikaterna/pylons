import { mkdtemp, rm } from "node:fs/promises";
import { buildAuthor } from "./build-author.js";
import { serveEditor } from "./serve.js";

const scratch = await mkdtemp("/tmp/opencode/pylons-title-editor-");
try {
  const { server } = await serveEditor(0, await buildAuthor(scratch));
  console.log(`Title editor: ${server.url}`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
