import assert from "node:assert/strict";
import { connect } from "node:net";
import { cwd } from "node:process";

// Use the browser's real token and literal wire headers so rejection cannot
// be attributed to an invalid token or automatic Host normalization.
function denied(url: URL, host: string, origin: string, upgrade: boolean) {
  const headers = [`GET ${url.pathname}${url.search} HTTP/1.1`, `Host: ${host}`];
  if (origin) headers.push(`Origin: ${origin}`);
  if (upgrade) {
    headers.push("Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Protocol: vite-hmr");
    headers.push("Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==");
  }
  return new Promise<void>((resolve, reject) => {
    const socket = connect(Number(url.port), "127.0.0.1", () => socket.write(`${headers.join("\r\n")}\r\n\r\n`));
    socket.setTimeout(3000, () => socket.destroy(Error("Missing rejection")));
    socket.on("error", reject);
    let response = "";
    socket.on("data", (chunk: Buffer) => {
      response += chunk.toString();
      if (!response.includes("\r\n")) return;
      socket.destroy();
      if (response.startsWith("HTTP/1.1 403 ")) resolve();
      else reject(Error(response.split("\r\n")[0]));
    });
    socket.on("close", () => reject(Error("Missing status")));
  });
}

export async function isolation(url: string, socket: string) {
  const http = new URL(url);
  const ws = new URL(socket);
  assert(ws.host === http.host && ws.protocol === "ws:" && ws.searchParams.has("token"));
  for (const target of [http, ws]) {
    await denied(target, "example.invalid", http.origin, target === ws);
    await denied(target, http.host, "https://example.invalid", target === ws);
  }
  await denied(ws, http.host, "", true);
  const response = await fetch(url, { headers: { Origin: http.origin } });
  assert(response.ok && !response.headers.has("access-control-allow-origin"));
  await response.text();
  for (const path of [`@fs${cwd()}/bun.lock`, "@fs/etc/hosts", "__open-in-editor", "Counter.tsx?raw", ".env", "%2e%2e%2fbun.lock"]) {
    assert.equal((await fetch(url + path)).status, 403, path);
  }
  assert.equal((await fetch(`${url}Counter.tsx`, { method: "POST" })).status, 403);
  for (const path of ["edit/records.ts", "records/latest?raw", `records/${"0".repeat(64)}.js`, "records/other.js"]) {
    assert.equal((await fetch(url + path)).status, 403, path);
  }
  console.log("HTTP, upgrade and file isolation passed");
}

export async function stopped(url: string) {
  await assert.rejects(fetch(url, { keepalive: false, signal: AbortSignal.timeout(2000) }), { code: "ConnectionRefused" });
  console.log("Listener stopped");
}
