import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fixture } from "./artifacts.js";
import { inspect } from "./debug-inspector.js";
import { capture, digest } from "./debug-target.js";

async function trial(pin: string, factory: string, handler: string) {
  const token = crypto.randomUUID();
  const child = spawn(process.execPath, ["--no-install", `--inspect=127.0.0.1:0/${token}`, "debug-target.ts", pin]);
  const exit = new Promise((done) => child.once("close", done));
  const endpoint = Promise.withResolvers<string>();
  const ready = Promise.withResolvers<void>();
  const results: string[] = [];
  createInterface({ input: child.stderr }).on("line", (line) => {
    if (line.trim().startsWith("ws://")) endpoint.resolve(line.trim());
    else if (!line.includes(token) && !/Bun Inspector|^-+$|^Listening:|^Inspect in browser:/.test(line)) console.error(line);
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line === "ready") ready.resolve();
    else results.push(line);
  });
  let socket: WebSocket | undefined;
  const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
  try {
    const connected = Promise.all([endpoint.promise, ready.promise]);
    const startup = await Promise.race([connected, exit.then(() => null)]);
    assert(startup, "debug target exited before demand");
    const [url] = startup;
    assert.match(url, new RegExp(`^ws://127\\.0\\.0\\.1:[0-9]+/${token}$`));
    socket = new WebSocket(url);
    await inspect(socket, factory, handler, () => child.stdin.end("invoke\n"));
    socket.close();
    assert.equal(await exit, 0);
    assert.deepEqual(results, [JSON.stringify({ success: true, data: { score: 14 } })]);
    console.log(`Captured ${pin}: one score=14, generation cleaned up`);
  } finally {
    clearTimeout(timer);
    socket?.close();
    if (child.exitCode === null) child.kill("SIGKILL");
    await exit;
  }
}

assert.match(process.cwd(), /^\/var\/tmp\/pylons-authoring\.\w+\/consumer$/);
mkdirSync("author");
writeFileSync("author/plugin.ts", fixture.entry);
writeFileSync("author/shade.ts", fixture.shade);
writeFileSync("author/zero.ts", fixture.zero);
const [unit] = (await capture()).units;
assert(unit && unit.entry === "./factory.generated.ts");
const factory = unit.sources[unit.entry];
assert(factory && unit.sources["./shade.ts"] === fixture.shade);
await trial(digest(unit), factory, fixture.shade);
