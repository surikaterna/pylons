import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { argv, cwd } from "node:process";
import { stopped } from "./isolation";
import { smoke } from "./smoke";
import { field, load } from "./vendor";
import { editable, recordsWatch } from "./watch";

const root = `${cwd()}/fixture`;
const boundary = `${root}/main.tsx`;
const client = `${cwd()}/node_modules/vite/dist/client`;
// Vite registers its upgrade handler here, never on the public-facing listener.
const upgrades = createServer();

async function viteServer(clientPort: number) {
  const create = field(await load("vite"), "createServer");
  const react = field(await load("@vitejs/plugin-react"), "default");
  assert(typeof create === "function" && typeof react === "function");
  const vite: unknown = await create({
    root,
    configFile: false,
    envFile: false,
    publicDir: false,
    css: { postcss: { plugins: [] } },
    esbuild: { tsconfigRaw: {} },
    cacheDir: `${root}/node_modules/.vite`,
    plugins: [react(), controlledHost()],
    optimizeDeps: { entries: ["index.html"] },
    server: {
      middlewareMode: true,
      // A partial page visit must not leave speculative transforms waiting on dependency scanning at shutdown.
      preTransformRequests: false,
      hmr: { server: upgrades, clientPort },
      cors: false,
      fs: { strict: true, allow: [root, client] },
    },
  });
  const serve = field(vite, "middlewares");
  const close = field(vite, "close");
  assert(typeof serve === "function" && typeof close === "function");
  const ws = field(vite, "ws");
  const send = field(ws, "send");
  assert(typeof send === "function");
  return { serve, close, notify: (digest: string) => send.call(ws, "customer:records", digest) };
}

function controlledHost() {
  return {
    name: "customer-host",
    handleHotUpdate({ file, server }: { file: string; server: { ws: { send(event: string, data: string): void } } }) {
      if (file !== boundary || argv[2] === "smoke") return;
      // Vite invalidates the module, but must not navigate before the host has shut down.
      server.ws.send("customer:reload", "host");
      return [];
    },
  };
}

function allowed(req: IncomingMessage, host: string, upgrade: boolean) {
  if (req.method !== "GET" || req.headers.host !== host) return false;
  if ((upgrade || req.headers.origin !== undefined) && req.headers.origin !== `http://${host}`) return false;
  const path = req.url ?? "";
  if (upgrade) return req.headers["sec-websocket-protocol"] === "vite-hmr" && /^\/\?token=[\w-]+$/.test(path);
  if (path === `/@fs${client}/env.mjs`) return true;
  if (/^\/records\/(?:latest|[a-f0-9]{64}\.js(?:\?import)?)$/.test(path)) return true;
  return /^\/(?:index\.html|@vite\/client|@react-refresh|(?:main|Counter|Customer)\.tsx|services\.js|node_modules\/\.vite\/deps\/[\w.-]+\.js)?(?:\?[vt]=[\da-f]+)?$/.test(
    path,
  );
}

assert(/^\/var\/tmp\/customer-refresh\.\w+$/.test(cwd()));
const server = createServer();
server.listen(0, "127.0.0.1");
const address = server.address();
assert(address && typeof address === "object" && address.address === "127.0.0.1");
const host = `127.0.0.1:${address.port}`;
const url = `http://${host}/`;
const file = `${root}/${argv[2] === "smoke" ? "Counter" : "Customer"}.tsx`;

async function run(port: number) {
  const started = performance.now();
  const vite = await viteServer(port);
  const records = argv[2] === "smoke" ? undefined : await recordsWatch(vite.notify);
  if (argv[2] === "benchmark") console.log("Cold Vite + initial records validation ms", performance.now() - started);
  server.on("request", (req, res) => {
    if (!allowed(req, host, false)) return res.writeHead(403).end();
    if (req.url?.startsWith("/records/")) {
      if (records && req.url === "/records/latest") return res.writeHead(200, { "Cache-Control": "no-store" }).end(records.latest());
      const code = records?.modules.get(req.url.replace(/\?import$/, ""));
      if (!code) return res.writeHead(403).end();
      return res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "private, max-age=31536000, immutable" }).end(code);
    }
    vite.serve(req, res);
  });
  server.on("upgrade", (req, socket, head) => {
    if (!allowed(req, host, true)) return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    upgrades.emit("upgrade", req, socket, head);
  });
  try {
    console.log(url, file, records ? `${editable} ${boundary}` : "");
    if (argv[2] !== "dev") return await smoke(url, file, records, argv[2]);
    await new Promise<void>((done) => {
      process.once("SIGINT", done);
      process.once("SIGTERM", done);
    });
  } finally {
    await records?.close();
    await vite.close();
  }
}

try {
  await run(address.port);
} finally {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}
await stopped(url);
