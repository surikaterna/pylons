import { resolve } from "node:path";
import { buildContracts } from "../../scripts/contracts-build.js";
import { buildCore } from "../../scripts/core-build.js";
import { serveEditor } from "./serve.js";

const root = resolve(import.meta.dir, "../..");
await buildContracts(root);
await buildCore(root);
const server = await serveEditor(0);
console.log(`Title editor: ${server.url}`);
