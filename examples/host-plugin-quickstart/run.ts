import { mkdtemp, rm } from "node:fs/promises";
import { buildAuthor } from "./build-author.js";
import { materializeInstall } from "./materialize-install.js";
import { serveEditor } from "./serve.js";

const scratch = await mkdtemp("/tmp/opencode/pylons-title-editor-");
try {
  const install = await materializeInstall(scratch, await buildAuthor(scratch));
  const { server } = await serveEditor(0, install);
  console.log(`Title editor: ${server.url}`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
