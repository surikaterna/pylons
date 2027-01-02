import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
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

async function serve(signal: AbortSignal) {
  const [editor, realm, page, catalog] = await Promise.all([
    bundle("editor.ts", "esm"),
    bundle("realm-worker.ts", "iife"),
    Bun.file(join(example, "index.html")).text(),
    operatorCatalog(),
  ]);
  signal.throwIfAborted();
  // The dev feed keeps this menu current; manual metadata refresh is ordinary-editor only.
  const markup = page.replace("/editor.js", "/dev/editor.js").replace(/\n[ \t]*<button id="(?:refresh|revoke)-actions"[^<]*<\/button>/g, "");
  let origin: string | undefined;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request): Response {
      if (request.headers.get("Host") !== server.url.host || request.method !== "GET") return new Response(null, { status: 403 });
      const url = new URL(request.url);
      if (url.pathname === "/") return new Response(markup, { headers: html });
      if (url.pathname === "/dev/editor.js") return new Response(editor, { headers: javascript });
      if (url.pathname === "/dev/realm.js") return new Response(realm, { headers: javascript });
      if (url.pathname === "/dev/realm") return realmPage(server.url.origin);
      if (url.pathname === "/dev/config" && origin) return Response.json({ origin, catalog }, { headers: { "cache-control": "no-store" } });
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

async function copyAuthor(scratch: string) {
  await cp(join(example, "author"), join(scratch, "author"), { recursive: true });
  await cp(join(example, "title-contract.ts"), join(scratch, "title-contract.ts"));
  await symlink(join(example, "../../node_modules"), join(scratch, "node_modules"), "dir");
}

function interrupted(signal: AbortSignal, error: unknown) {
  return signal.aborted && error === signal.reason;
}

async function dispose(close: () => Promise<void>, preserveFailure: boolean) {
  try {
    await close();
  } catch (error) {
    if (!preserveFailure) throw error;
    console.error("Could not fully clean up the dev editor");
  }
}

export async function launchEditor(start = startProducer, signal = new AbortController().signal) {
  if (Bun.version !== "1.4.2") throw new Error("Use pinned Bun 1.4.2");
  let scratch: string | undefined;
  let app: Awaited<ReturnType<typeof serve>> | undefined;
  let producer: Awaited<ReturnType<typeof startProducer>> | undefined;
  const close = async () => {
    try {
      await app?.server.stop(true);
    } finally {
      try {
        await producer?.close();
      } finally {
        if (scratch) await rm(scratch, { recursive: true, force: true });
      }
    }
  };
  try {
    signal.throwIfAborted();
    scratch = await mkdtemp("/tmp/opencode/pylons-title-dev.");
    signal.throwIfAborted();
    await copyAuthor(scratch);
    signal.throwIfAborted();
    app = await serve(signal);
    const { server } = app;
    signal.throwIfAborted();
    producer = await start(scratch, server.url.origin, signal);
    signal.throwIfAborted();
    app.attach(producer.origin);
    return { url: server.url.href, scratch, producer, close };
  } catch (error) {
    await dispose(close, !interrupted(signal, error));
    throw error;
  }
}

type StopReason = { kind: "operator" } | { kind: "producer"; code: number };

async function runEditor() {
  const scope = new AbortController();
  const stop = Promise.withResolvers<StopReason>();
  const request = () => {
    stop.resolve({ kind: "operator" });
    scope.abort();
  };
  process.on("SIGINT", request);
  process.on("SIGTERM", request);
  let editor: Awaited<ReturnType<typeof launchEditor>> | undefined;
  let failed = false;
  try {
    editor = await launchEditor(startProducer, scope.signal);
    scope.signal.throwIfAborted();
    console.log(`Title editor: ${editor.url}\nDevhost: ${editor.producer.origin}\nEdit: ${join(editor.scratch, "author/title-case/convertTitle.ts")}`);
    void editor.producer.exited.then((code) => stop.resolve({ kind: "producer", code }), stop.reject);
    const reason = await stop.promise;
    if (reason.kind === "producer") {
      failed = true;
      process.exitCode = 1;
      console.error(`Devhost exited unexpectedly after startup (exit status ${reason.code})`);
    }
  } catch (error) {
    if (!interrupted(scope.signal, error)) {
      failed = true;
      throw error;
    }
  } finally {
    try {
      if (editor) await dispose(editor.close, failed);
    } finally {
      process.off("SIGINT", request);
      process.off("SIGTERM", request);
    }
  }
}

if (import.meta.main) await runEditor();
