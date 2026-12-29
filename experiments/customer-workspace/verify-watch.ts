import assert from "node:assert/strict";
import { renameSync, writeFileSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { client } from "./client.ts";
import { Workspace } from "./host.ts";
import { a, b, second } from "./save.ts";
import { SourceWatch } from "./watch.ts";

const directory = await mkdtemp(join(import.meta.dirname, "watch-"));
const original = join(directory, "customer.ts");

function replace(source: string) {
  const temporary = `${original}.new`;
  writeFileSync(temporary, source);
  renameSync(temporary, original);
}

async function recovery(host: Workspace, watcher: SourceWatch, invalid: string, expected: RegExp) {
  const api = client(host);
  writeFileSync(original, a);
  await watcher.next(a);
  writeFileSync(original, invalid);
  await assert.rejects(watcher.next(invalid), expected);
  assert.deepEqual(await api.renameCustomer({ ...second, expectedRevision: 0 }), { revision: 1 });
  assert.deepEqual(host.snapshot(), { id: "one", name: "Bea", revision: 1 });
  writeFileSync(original, b);
  await watcher.next(b);
  replace(b);
  await watcher.next(b);
  assert.deepEqual(host.trace, ["activate A", "invoke A: Bea", "activate B", "stop A"]);
  assert.deepEqual(await api.renameCustomer(second), { revision: 2 });
  assert.deepEqual(host.snapshot(), { id: "one", name: "B/one/1/Bea", revision: 2 });
  return api;
}

async function burst(host: Workspace, watcher: SourceWatch, api: ReturnType<typeof client>) {
  const latest = b.replaceAll('"B"', '"D"');
  replace(a);
  writeFileSync(original, b.replaceAll('"B"', '"C"'));
  replace(latest);
  await watcher.next(latest);
  assert.deepEqual(await api.renameCustomer({ ...second, expectedRevision: 2 }), { revision: 3 });
  assert.deepEqual(host.snapshot(), { id: "one", name: "D/one/2/Bea", revision: 3 });
  const pending = assert.rejects(watcher.next(a), /watch closed/);
  replace(a);
  await watcher.close();
  await pending;
  await assert.rejects(watcher.next(a), /watch closed/);
}

async function trial(invalid: string, expected: RegExp, includeBurst = false) {
  const host = new Workspace();
  const watcher = new SourceWatch(host, original);
  try {
    const api = await recovery(host, watcher, invalid, expected);
    if (includeBurst) await burst(host, watcher, api);
  } finally {
    try {
      await watcher.close();
    } finally {
      await host.close();
    }
  }
  const ending = includeBurst ? ["activate D", "stop B", "invoke D: D/one/2/Bea", "stop D"] : ["stop B"];
  assert.deepEqual(host.trace.slice(4), ["invoke B: B/one/1/Bea", ...ending]);
  console.log("watched recovery, duplicate and close", includeBurst ? "TS2339 + burst" : invalid || "(empty)", host.trace);
}

try {
  await copyFile(new URL("./request.ts", import.meta.url), join(directory, "request.ts"));
  await trial("", /missing mapped output/);
  await trial("export type Customer = string;", /missing mapped output/);
  await trial(b.replace("request.id", "request.missing"), /compile TS2339/, true);
} finally {
  await rm(directory, { recursive: true, force: true });
}
