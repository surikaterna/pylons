import { join } from "node:path";
import { mfRelease } from "./mf-release.js";

export async function serveEditor(port: number, artifact: string) {
  const build = await Bun.build({ entrypoints: [join(import.meta.dir, "editor.ts")], target: "browser", metafile: true });
  const editor = build.outputs.find((output) => output.kind === "entry-point");
  if (!build.success || !editor) throw new Error(`Editor bundle failed: ${build.logs.join("\n")}`);
  const page = Bun.file(join(import.meta.dir, "index.html"));
  const remote = await Bun.file(artifact).bytes();
  if (new Bun.CryptoHasher("sha256").update(remote).digest("hex") !== mfRelease.digest) throw new Error("Unapproved remote script");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method !== "GET") return new Response(null, { status: 405 });
      if (path === "/") return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
      if (path === "/editor.js") return new Response(editor, { headers: { "content-type": "text/javascript" } });
      if (path === mfRelease.artifactPath) return new Response(remote, { headers: { "content-type": "text/javascript" } });
      return new Response("Not found", { status: 404 });
    },
  });
  return { server, inputs: Object.keys(build.metafile?.inputs ?? {}) };
}
