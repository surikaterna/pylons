import assert from "node:assert/strict";
import { once } from "node:events";
import { renameSync, writeFileSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { findSourceMap, type SourceMap } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { client } from "./client.ts";
import { Workspace } from "./host.ts";
import type { Customers } from "./request.ts";
import { a, b, install, second } from "./save.ts";
import { SourceWatch } from "./watch.ts";

const lines = b.split("\n");
const line = lines.findIndex((text) => text.includes('const proposed = ["B"'));
const statement = lines[line] ?? "";
const column = statement.indexOf("const proposed");
assert(line >= 0 && column >= 0);
const ready = ["activate A", "invoke A: Ada", "activate B", "stop A"];

function generated(map: SourceMap, output: string) {
  for (const [lineNumber, text] of output.split("\n").entries()) {
    const columnNumber = text.search(/\S/);
    if (columnNumber < 0) continue;
    const entry = map.findEntry(lineNumber, columnNumber);
    if ("originalLine" in entry && entry.originalLine === line && entry.originalColumn === column) return { lineNumber, columnNumber };
  }
  throw Error("no mapped B declaration");
}

function verifyPause(message: unknown, map: SourceMap, source: string) {
  assert(message && typeof message === "object" && "values" in message);
  assert("lineNumber" in message && typeof message.lineNumber === "number");
  assert("columnNumber" in message && typeof message.columnNumber === "number");
  const hit = map.findEntry(message.lineNumber, message.columnNumber);
  assert("originalSource" in hit);
  assert.equal(hit.originalSource, source);
  assert.equal(hit.originalLine, line);
  // V8 moves a declaration breakpoint to the initializer.
  assert(hit.originalColumn >= column && hit.originalColumn < statement.indexOf(";"));
  assert.deepEqual(message.values, { input: second, request: second, version: "B", trace: ready });
  console.log(`Node ${process.version} resumed customer.ts:${line + 1}:${hit.originalColumn + 1}`, message.values);
}

async function rename(host: Workspace, api: Customers) {
  const gate = host.holdNextResult();
  const pending = api.renameCustomer(second);
  try {
    await Promise.race([gate.arrived.promise, pending.then(() => assert.fail("early publication"))]);
    assert.deepEqual(host.snapshot(), { id: "one", name: "Ada", revision: 1 });
    assert.deepEqual(host.trace, [...ready, "invoke B: B/one/1/Bea"]);
  } finally {
    gate.release.resolve();
  }
  return pending;
}

async function debug(host: Workspace, api: Customers, original: string, artifact: Awaited<ReturnType<typeof install>>) {
  const map = findSourceMap(fileURLToPath(artifact.url));
  assert(map);
  const source = pathToFileURL(original).href;
  assert.deepEqual(map.payload.sources, [source]);
  assert.deepEqual(map.payload.sourcesContent, [b]);
  assert.deepEqual(host.trace, ready);
  assert.deepEqual(host.snapshot(), { id: "one", name: "Ada", revision: 1 });
  const workerData = { ...artifact, ...generated(map, artifact.output) };
  const worker = new Worker(new URL("./inspector.ts", import.meta.url), { workerData });
  try {
    const options = { signal: AbortSignal.timeout(8000) };
    const [bound] = await once(worker, "message", options);
    assert.equal(bound, "bound");
    const observation = once(worker, "message", options);
    const exit = once(worker, "exit", options);
    const [[pause], [code], ack] = await Promise.all([observation, exit, rename(host, api)]);
    assert.equal(code, 0);
    verifyPause(pause, map, source);
    assert.deepEqual(ack, { revision: 2 });
    assert.deepEqual(host.snapshot(), { id: "one", name: "B/one/1/Bea", revision: 2 });
  } finally {
    await worker.terminate();
  }
}

async function trial(mode: "explicit" | "watched") {
  const host = new Workspace();
  const directory = await mkdtemp(join(import.meta.dirname, "debug-"));
  const original = join(directory, "customer.ts");
  let watcher: SourceWatch | undefined;
  try {
    const api = client(host);
    await copyFile(new URL("./request.ts", import.meta.url), join(directory, "request.ts"));
    if (mode === "watched") {
      watcher = new SourceWatch(host, original);
      writeFileSync(original, a);
      await watcher.next(a);
    } else {
      await install(host, original, a);
    }
    assert.deepEqual(await api.renameCustomer({ id: "one", name: " Ada ", expectedRevision: 0 }), { revision: 1 });
    if (watcher) {
      writeFileSync(`${original}.new`, b);
      renameSync(`${original}.new`, original);
      await debug(host, api, original, await watcher.next(b));
    } else {
      await debug(host, api, original, await install(host, original, b));
    }
  } finally {
    try {
      await watcher?.close();
    } finally {
      await host.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
  assert.deepEqual(host.trace, [...ready, "invoke B: B/one/1/Bea", "stop B"]);
  console.log(mode, "one acknowledged B commit", host.snapshot());
}

await trial("explicit");
await trial("watched");
