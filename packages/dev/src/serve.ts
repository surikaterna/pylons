import { artifactPath, bootstrap, report, Session } from "./session.js";

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

function changes(search: string, session: Session): Response {
  const after = /^\?after=(0|[1-9][0-9]{0,15})$/.exec(search)?.[1];
  if (after === undefined) return json({ error: "Expected integer after cursor" }, 400);
  const result = session.since(Number(after));
  if (result === "invalid-cursor") return json({ error: "Invalid or ahead cursor" }, 400);
  if (result === "cursor-expired") return json({ code: result }, 410);
  return json(result);
}

function routes(request: Request, session: Session): Response {
  if (request.method !== "GET") return json({ error: "GET only" }, 405);
  const url = new URL(request.url);
  if (url.pathname === "/changes") return changes(url.search, session);
  if (url.search) return json({ error: "Not found" }, 404);
  if (url.pathname === "/catalog") return json(session.catalog());
  const id = artifactPath.exec(url.pathname)?.[1];
  const source = id && session.artifact(id);
  if (source === undefined) return json({ error: "Not found" }, 404);
  return new Response(source, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "private, max-age=31536000, immutable",
      ETag: `"${id}"`,
    },
  });
}

function listen(session: Session, allowedOrigin: string | undefined) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 5,
    maxRequestBodySize: 1024,
    fetch(request) {
      if (request.headers.get("Host") !== server.url.host) return json({ error: "Invalid Host" }, 403);
      const origin = request.headers.get("Origin");
      if (origin !== null && origin !== allowedOrigin && origin !== server.url.origin) return json({ error: "Invalid Origin" }, 403);
      const response = routes(request, session);
      response.headers.set("X-Content-Type-Options", "nosniff");
      response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
      response.headers.set("Vary", "Origin");
      if (!response.headers.has("Cache-Control")) response.headers.set("Cache-Control", "no-store");
      if (origin && origin === allowedOrigin) response.headers.set("Access-Control-Allow-Origin", origin);
      return response;
    },
  });
  return server;
}

if (!process.send) throw new Error("Start the devhost CLI, not its HTTP worker");

process.once("disconnect", () => process.exit(0));
process.once("message", (value: unknown) => {
  const session = new Session(bootstrap(value));
  const server = listen(session, process.argv[2]);
  process.on("message", (update: unknown) => {
    const { name, source } = report(update);
    session.report(name, source);
  });
  console.log(JSON.stringify({ url: server.url.origin, catalog: `${server.url.origin}/catalog`, ...session.catalog() }));
  process.send?.("ready");
});
process.send("boot");
