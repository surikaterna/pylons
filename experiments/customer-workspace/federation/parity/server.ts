import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { resolve } from "node:path";
import { cwd } from "node:process";
import { stopped } from "../../refresh/isolation";
import { field, load } from "../../refresh/vendor";

const root = resolve(import.meta.dir, "..");
const client = `${cwd()}/node_modules/vite/dist/client`;

// Observe the binding used at each emitted call site, including refreshed Card.
const devIdentity = {
  name: "check-card-jsx-dev",
  enforce: "post",
  transform(code: string, id: string) {
    if (id !== `${root}/fixtures/card.tsx` && id !== `${root}/parity/main.tsx`) return;
    const binding = code.match(/\b(\w*jsxDEV\w*)\(\s*(?:Card|"button"),/)?.[1];
    assert(binding, `Missing emitted jsxDEV call in ${id}`);
    return `${code}
      if (typeof ${binding} !== "function" || (window.cardJsxDev ??= ${binding}) !== ${binding}) throw Error("jsxDEV identity");
      window.devSites = (window.devSites ?? 0) + 1;`;
  },
};

async function viteServer(upgrades: Server, clientPort: number) {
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
    plugins: [react(), devIdentity],
    resolve: { alias: { "customer-label": `${root}/fixtures/label.ts` }, dedupe: ["react", "react-dom"] },
    optimizeDeps: { entries: ["index.html"] },
    server: {
      middlewareMode: true,
      preTransformRequests: false,
      hmr: { server: upgrades, clientPort },
      cors: false,
      fs: { strict: true, allow: [root, client] },
    },
  });
  const serve = field(vite, "middlewares");
  const close = field(vite, "close");
  assert(typeof serve === "function" && typeof close === "function");
  return { serve, close };
}

function allowed(req: IncomingMessage, host: string, upgrade: boolean) {
  if (req.method !== "GET" || req.headers.host !== host) return false;
  if ((upgrade || req.headers.origin !== undefined) && req.headers.origin !== `http://${host}`) return false;
  const path = req.url ?? "";
  if (upgrade) return req.headers["sec-websocket-protocol"] === "vite-hmr" && /^\/\?token=[\w-]+$/.test(path);
  if (path === `/@fs${client}/env.mjs`) return true;
  if (/^\/fixtures\/(?:card\.tsx|(?:detail|label|identity)\.ts)(?:\?t=\d+)?$/.test(path)) return true;
  return /^\/(?:@vite\/client|@react-refresh|parity\/main\.tsx|node_modules\/\.vite\/deps\/[\w.-]+\.js)?(?:\?[vt]=[\da-f]+)?$/.test(path);
}

export async function serveCard(check: (url: string) => Promise<void>) {
  assert(/^\/var\/tmp\/customer-refresh\.\w+$/.test(cwd()));
  const upgrades = createServer();
  const server = createServer();
  server.listen(0, "127.0.0.1");
  const address = server.address();
  assert(address && typeof address === "object" && address.address === "127.0.0.1");
  const host = `127.0.0.1:${address.port}`;
  const url = `http://${host}/`;
  try {
    const vite = await viteServer(upgrades, address.port);
    server.on("request", (req, res) => {
      if (!allowed(req, host, false)) return res.writeHead(403).end();
      vite.serve(req, res);
    });
    server.on("upgrade", (req, socket, head) => {
      if (!allowed(req, host, true)) return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      upgrades.emit("upgrade", req, socket, head);
    });
    try {
      await check(url);
    } finally {
      await vite.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
  await stopped(url);
}
