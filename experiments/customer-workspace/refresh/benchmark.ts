import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import type { Locator, Page } from "playwright-core";
import { initial, prepare, running, teardown, unchanged } from "./customer-check";
import { changed, checkModule } from "./service-check";
import { editable, type Watcher } from "./watch";

export async function painted(target: Locator) {
  await target.waitFor({ state: "visible" });
  await target.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  assert(await target.isVisible());
  return performance.now();
}

async function swap(page: Page, watcher: Watcher, source: string, index: number) {
  const old = watcher.latest();
  const next = page.getByRole("button", { name: "Next customer" });
  const result = page.getByText(`Name${index} #${index % 2 === 0 ? 2 : 1}`, { exact: true });
  const save = performance.now();
  writeFileSync(editable, source);
  await changed(page, old);
  const ready = performance.now() - save;
  await next.click();
  const visible = (await painted(result)) - save;
  checkModule(watcher, source);
  assert.equal(await page.evaluate(() => customerFixture.services.records.digest()), watcher.latest());
  assert.equal(watcher.publications(), index + 2);
  assert.equal(watcher.modules.size, index + 2);
  assert.equal(watcher.rejected(), 0);
  return { ready, visible };
}

function summary(raw: number[]) {
  const sorted = raw.toSorted((a, b) => a - b);
  const n = raw.length;
  const lower = sorted[Math.floor((n - 1) / 2)];
  const upper = sorted[Math.floor(n / 2)];
  assert(lower !== undefined && upper !== undefined);
  return { n, median: (lower + upper) / 2, p95: sorted[Math.ceil(n * 0.95) - 1], raw };
}

export async function benchmark(page: Page, file: string, watcher: Watcher) {
  const before = await prepare(page);
  const component = readFileSync(file, "utf8");
  const records = readFileSync(editable, "utf8");
  const trace = [...initial];
  const samples = [];
  try {
    for (let i = 0; i <= 20; i++) {
      const source = component.replace("Before:", `Edit${i}:`);
      const label = page.getByRole("button", { name: `Edit${i}: 1`, exact: true });
      const digest = watcher.latest();
      const save = performance.now();
      writeFileSync(file, source);
      const ui = (await painted(label)) - save;
      assert.equal(await page.evaluate(() => customerFixture.services.records.digest()), digest);
      await unchanged(before);
      await running(page, trace);
      const service = await swap(page, watcher, records.replace("Ada", `Name${i}`), i);
      trace.push("load customers.records", "start customers.records", "stop customers.records", "invoke customers.records");
      await running(page, trace);
      await unchanged(before);
      assert(await label.isVisible());
      const row = { ui, ...service };
      if (i === 0) console.log("Excluded warmup ms", JSON.stringify(row));
      else samples.push(row);
    }
    await teardown(page, trace);
  } catch (error) {
    console.error("Benchmark stopped at first failure", JSON.stringify({ failures: 1, completed: samples }));
    throw error;
  } finally {
    await before.dispose();
  }
  const ui = summary(samples.map((row) => row.ui));
  const ready = summary(samples.map((row) => row.ready));
  const visible = summary(samples.map((row) => row.visible));
  console.log("Warm ms", JSON.stringify({ failures: 0, ui, ready, visible }));
}
