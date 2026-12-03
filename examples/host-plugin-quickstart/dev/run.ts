import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { grantLifetime } from "../grant.js";
import { startProducer } from "./producer-process.js";

const example = join(import.meta.dir, "..");
const authors = ["title-tools", "slugify-title", "title-case"];
const javascript = { "content-type": "text/javascript", "x-content-type-options": "nosniff" };
const html = { "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer" };

async function bundle(entry: string, format: "esm" | "iife") {
  const output = await Bun.build({ entrypoints: [join(import.meta.dir, entry)], target: "browser", format });
  const artifact = output.outputs.find(({ kind }) => kind === "entry-point");
  if (!output.success || !artifact) throw new Error(`Dev editor build failed (${entry}): ${output.logs.join("\n")}`);
  return artifact;
}

async function operatorCatalog() {
  const packages = await Promise.all(authors.map((name) => Bun.file(join(example, "author", name, "package.json")).json()));
  return { packages, operator: await Bun.file(join(example, "install-with-title-case/operator.json")).json() };
}

async function serve() {
  const [editor, realm, page, catalog] = await Promise.all([
    bundle("editor.ts", "esm"),
    bundle("realm-worker.ts", "iife"),
    Bun.file(join(example, "index.html")).text(),
    operatorCatalog(),
  ]);
  let origin: string | undefined;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request): Response {
      if (request.headers.get("Host") !== server.url.host || request.method !== "GET") return new Response(null, { status: 403 });
      const url = new URL(request.url);
      if (url.pathname === "/") return new Response(page.replace("/editor.js", "/dev/editor.js"), { headers: html });
      if (url.pathname === "/dev/editor.js") return new Response(editor, { headers: javascript });
      if (url.pathname === "/dev/realm.js") return new Response(realm, { headers: javascript });
      if (url.pathname === "/dev/realm") return realmPage(server.url.origin);
      if (url.pathname === "/dev/config" && origin)
        return Response.json({ origin, catalog, expiresAt: Date.now() + grantLifetime }, { headers: { "cache-control": "no-store" } });
      return new Response("Not found", { status: 404 });
    },
  });
  return {
    server,
    attach: (producerOrigin: string) => {
      origin = producerOrigin;
    },
  };
}

function realmPage(origin: string) {
  return new Response("<!doctype html><meta charset=utf-8><title>Local action runtime</title><script defer src=/dev/realm.js></script>", {
    headers: {
      ...html,
      "content-security-policy": `sandbox allow-scripts; default-src 'none'; script-src ${origin} blob:; frame-ancestors ${origin}; base-uri 'none'`,
    },
  });
}

async function scratchCopy() {
  const scratch = await mkdtemp("/tmp/opencode/pylons-title-dev.");
  try {
    await cp(join(example, "author"), join(scratch, "author"), { recursive: true });
    await cp(join(example, "title-contract.ts"), join(scratch, "title-contract.ts"));
    await symlink(join(example, "../../node_modules"), join(scratch, "node_modules"), "dir");
    return scratch;
  } catch (error) {
    await rm(scratch, { recursive: true, force: true });
    throw error;
  }
}

export async function launchEditor(start = startProducer) {
  if (Bun.version !== "1.4.2") throw new Error("Use pinned Bun 1.4.2");
  const scratch = await scratchCopy();
  let app: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    app = await serve();
    const { server } = app;
    const producer = await start(scratch, server.url.origin);
    app.attach(producer.origin);
    return {
      url: server.url.href,
      scratch,
      producer,
      async close() {
        await Promise.all([producer.close(), server.stop(true)]);
        await rm(scratch, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await app?.server.stop(true);
    await rm(scratch, { recursive: true, force: true });
    throw error;
  }
}

if (import.meta.main) {
  const editor = await launchEditor();
  console.log(`Title editor: ${editor.url}\nDevhost: ${editor.producer.origin}\nEdit: ${join(editor.scratch, "author/title-case/handler.ts")}`);
  const stop = Promise.withResolvers<void>();
  const request = () => stop.resolve();
  process.once("SIGINT", request);
  process.once("SIGTERM", request);
  try {
    await Promise.race([editor.producer.exited, stop.promise]);
  } finally {
    process.off("SIGINT", request);
    process.off("SIGTERM", request);
    await editor.close();
  }
}
