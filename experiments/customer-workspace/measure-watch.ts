import assert from "node:assert/strict";
import { renameSync, writeFileSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { client } from "./client.ts";
import { Workspace } from "./host.ts";
import { report } from "./samples.ts";
import { a, b, second } from "./save.ts";
import { SourceWatch } from "./watch.ts";

const loaded = new Set<string>();

async function trial(proxy: boolean, original: string) {
  const host = new Workspace();
  const api = proxy ? client(host) : host;
  const watcher = new SourceWatch(host, original);
  try {
    writeFileSync(original, a);
    const first = await watcher.next(a);
    assert.deepEqual(await api.renameCustomer({ ...second, expectedRevision: 0 }), { revision: 1 });
    const start = performance.now();
    writeFileSync(`${original}.new`, b);
    renameSync(`${original}.new`, original);
    const replacement = await watcher.next(b);
    const elapsed = performance.now() - start;
    for (const { url } of [first, replacement]) {
      assert.ok(!loaded.has(url), `Reused ESM URL: ${url}`);
      loaded.add(url);
    }
    assert.deepEqual(host.trace, ["activate A", "invoke A: Bea", "activate B", "stop A"]);
    assert.deepEqual(host.snapshot(), { id: "one", name: "Bea", revision: 1 });
    assert.deepEqual(await api.renameCustomer(second), { revision: 2 });
    assert.deepEqual(host.snapshot(), { id: "one", name: "B/one/1/Bea", revision: 2 });
    return elapsed;
  } finally {
    try {
      await watcher.close();
    } finally {
      await host.close();
    }
  }
}

async function freshTrial(proxy: boolean) {
  const directory = await mkdtemp(join(import.meta.dirname, "timed-"));
  try {
    await copyFile(new URL("./request.ts", import.meta.url), join(directory, "request.ts"));
    return await trial(proxy, join(directory, "customer.ts"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const control: number[] = [];
const proxy: number[] = [];
for (let i = 0; i < 6; i++) {
  for (const viaClient of i % 2 ? [true, false] : [false, true]) {
    const elapsed = await freshTrial(viaClient);
    (viaClient ? proxy : control).push(elapsed);
  }
}
report("control save ms", control);
report("proxy save ms", proxy);
