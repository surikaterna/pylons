import { join } from "node:path";
import { catalogBytes, catalogReadTimeout, grantLifetime } from "./grant.js";
import { catalogPath } from "./operator-catalog.js";
import { readInstall } from "./read-install.js";

type CheckCatalog = Awaited<ReturnType<typeof readInstall>>["checkedCatalog"];
const catalogHeaders = { "content-type": "application/json", "cache-control": "no-store" };

async function issueCatalog(check: CheckCatalog, request: Request) {
  const started = Date.now();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(catalogReadTimeout)]);
  const { promise, reject } = Promise.withResolvers<never>();
  const cancel = () => reject(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    const { payload, publish } = await Promise.race([check(signal), promise]);
    const expiresAt = started + grantLifetime;
    const json = JSON.stringify({ ...payload, expiresAt });
    signal.throwIfAborted();
    if (Date.now() >= started + catalogReadTimeout || Buffer.byteLength(json) > catalogBytes) throw new Error("Catalog read exceeded its budget");
    publish();
    return new Response(json, { headers: catalogHeaders });
  } catch {
    return new Response(null, { status: 503, headers: catalogHeaders });
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export async function serveEditor(port: number, install: string) {
  const { checkedCatalog, artifact } = await readInstall(install);
  const build = await Bun.build({ entrypoints: [join(import.meta.dir, "editor.ts")], target: "browser", metafile: true });
  const editor = build.outputs.find((output) => output.kind === "entry-point");
  if (!build.success || !editor) throw new Error(`Editor bundle failed: ${build.logs.join("\n")}`);
  const page = Bun.file(join(import.meta.dir, "index.html"));
  const javascript = { "content-type": "text/javascript" };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method !== "GET") return new Response(null, { status: 405 });
      if (path === "/") return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
      if (path === "/editor.js") return new Response(editor, { headers: javascript });
      if (path === catalogPath) return issueCatalog(checkedCatalog, request);
      const remote = artifact(path);
      if (remote) return new Response(remote, { headers: javascript });
      return new Response("Not found", { status: 404 });
    },
  });
  return { server, inputs: Object.keys(build.metafile?.inputs ?? {}) };
}

if (import.meta.main) {
  const install = process.argv[2];
  if (!install) throw new Error("Usage: bun serve.ts /path/to/materialized-install");
  const { server } = await serveEditor(0, install);
  console.log(`Title editor: ${server.url}`);
}
