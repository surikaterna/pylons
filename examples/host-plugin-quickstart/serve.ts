import { join } from "node:path";

// Bundle the editor only; the operator's plugin artifact locators are never served.
export async function serveEditor(port: number) {
  const build = await Bun.build({ entrypoints: [join(import.meta.dir, "editor.ts")], target: "browser" });
  const editor = build.outputs.find((output) => output.kind === "entry-point");
  if (!build.success || !editor) throw new Error(`Editor bundle failed: ${build.logs.join("\n")}`);
  const page = Bun.file(join(import.meta.dir, "index.html"));
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method !== "GET") return new Response(null, { status: 405 });
      if (path === "/") return new Response(page);
      if (path === "/editor.js") return new Response(editor);
      return new Response("Not found", { status: 404 });
    },
  });
}
