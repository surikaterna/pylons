import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import type { Page, WebSocket } from "playwright-core";
import { changed, checkModule, incompatible, preserved, snapshot } from "./service-check";
import { startupCheck } from "./startup-check";
import { editable, type Watcher } from "./watch";

async function repair(page: Page, file: string, errors: string[]) {
  const source = readFileSync(file, "utf8");
  const failed = page.waitForResponse((response) => response.url().includes("/Customer.tsx?") && response.status() >= 400);
  writeFileSync(file, `${source}\nconst broken = ;`);
  const response = await failed;
  await page
    .locator("vite-error-overlay")
    .getByText(/Customer\.tsx: Unexpected token/)
    .first()
    .waitFor();
  // Vite 5's bundled watcher discards same-path changes for 50 ms.
  await setTimeout(60);
  writeFileSync(file, source.replace("Before:", "Repaired:"));
  await page.getByRole("button", { name: "Repaired: 1" }).waitFor();
  await page.locator("vite-error-overlay").waitFor({ state: "detached" });
  assert.equal(errors.length, 3);
  assert(errors.includes(response.url()));
  assert(errors.some((error) => error.startsWith(`Failed to load resource: the server responded with a status of ${response.status()}`)));
  assert(errors.some((error) => error.startsWith("[hmr] Failed to reload /Customer.tsx.")));
  errors.length = 0;
}

async function burst(page: Page, records: Watcher, source: string, a: string) {
  await incompatible(page, records, a);
  const captured = records.nextSnapshot();
  const intermediate = source.replace("Ada", "Superseded");
  writeFileSync(editable, intermediate);
  assert.equal(await captured, intermediate);
  const latest = source.replace("Ada", "Grace");
  writeFileSync(editable, latest);
  await changed(page, a);
  checkModule(records, latest);
  assert.equal(records.publications(), 2);
  assert.equal(records.modules.size, 2);
  assert.equal(await page.evaluate(() => customerFixture.services.records.digest()), records.latest());
}

// Fail a single host-side lifecycle observation inside the real Core load or
// cleanup boundary. No editable handler receives a fault or scheduling port.
async function fault(page: Page, phase: "load" | "stop", queued: string) {
  return page.evaluateHandle(
    ({ phase, queued }) => {
      const { trace, records } = customerFixture.services;
      const push = trace.push.bind(trace);
      const schedule = records.schedule;
      const requests: string[] = [];
      records.schedule = (digest) => {
        requests.push(digest);
        return schedule(digest);
      };
      const next = Promise.withResolvers<void>();
      trace.push = (...items) => {
        const count = push(...items);
        if (!items.includes(`${phase} customers.records`)) return count;
        trace.push = push;
        if (phase === "stop") next.resolve(records.schedule(queued));
        throw Error("Injected lifecycle fault");
      };
      return { trace, requests, next: next.promise, offset: trace.length, restore: () => (records.schedule = schedule) };
    },
    { phase, queued },
  );
}

async function fail(page: Page, errors: string[], source: string, reason: string) {
  assert.deepEqual(errors, []);
  const logged = page.waitForEvent("console", (message) => message.type() === "error" && message.text().startsWith(`Error: Records ${reason} failed`));
  writeFileSync(editable, source);
  const message = await logged;
  assert.equal(errors.shift(), message.text());
}

async function refused(page: Page, errors: string[], source: string, records: Watcher) {
  const incumbent = records.latest();
  const probe = await fault(page, "load", incumbent);
  await fail(page, errors, source.replace("Ada", "Refused"), "demand");
  assert.notEqual(records.latest(), incumbent);
  assert.equal(await page.evaluate(() => customerFixture.services.records.digest()), incumbent);
  await page.getByRole("button", { name: "Next customer" }).click();
  await page.getByText("Grace #1").waitFor();
  const state = await probe.evaluate(({ requests, restore, trace, offset }) => {
    restore();
    return { requests, trace: trace.slice(offset) };
  });
  assert.deepEqual(state.requests, [records.latest()]);
  assert.deepEqual(state.trace, ["load customers.records", "load-failed", "invoke customers.records"]);
  await probe.dispose();
}

async function terminal(page: Page, errors: string[], source: string, first: string, records: Watcher) {
  const probe = await fault(page, "stop", first);
  await fail(page, errors, source.replace("Ada", "Lin"), "retirement");
  const result = await probe.evaluate(async ({ next, requests }, first) => {
    await next;
    const { records } = customerFixture.services;
    await records.schedule(first);
    const lookup = await records.lookup("2").catch((error: unknown) => String(error));
    return { stopped: records.stopped(), empty: !records.digest(), lookup, requests };
  }, first);
  assert.deepEqual(result, { stopped: true, empty: true, lookup: "Error: unavailable", requests: [records.latest(), first, first] });
  await page.getByRole("button", { name: "Next customer" }).click();
  return probe;
}

async function detached(page: Page, file: string, source: string, probe: Awaited<ReturnType<typeof fault>>, hmr: WebSocket) {
  // A subsequent component update on the same socket is a delivery barrier.
  const update = hmr.waitForEvent("framereceived", ({ payload }) => payload.toString().includes('"event":"customer:records"'));
  writeFileSync(editable, source.replace("Ada", "Future"));
  await update;
  writeFileSync(file, readFileSync(file, "utf8").replace("Repaired:", "Stopped:"));
  await page.getByRole("button", { name: "Stopped: 1" }).waitFor();
  await page.getByText("Grace #1").waitFor();
  const state = await probe.evaluate(({ requests, trace, offset }) => ({ requests, trace: trace.slice(offset) }));
  assert.equal(state.requests.length, 3);
  assert.deepEqual(state.trace, ["load customers.records", "start customers.records", "stop customers.records", "cleanup-failed", "stop customers.records"]);
  await probe.dispose();
}

export async function recoveryCheck(page: Page, file: string, records: Watcher, errors: string[], hmr: WebSocket) {
  await page.getByRole("button", { name: "Before: 0" }).click();
  const field = page.getByRole("textbox", { name: "Order draft" });
  await field.fill("rush");
  await page.getByText("Draft: rush", { exact: true }).waitFor();
  const before = await snapshot(page);
  await repair(page, file, errors);
  await preserved(before);
  assert.equal(await field.inputValue(), "rush");
  const first = records.latest();
  const source = readFileSync(editable, "utf8");
  await burst(page, records, source, first);
  const late = await before.evaluate(({ release, late }) => {
    release.resolve();
    return late;
  });
  assert.equal(late, "Error: stale result");
  await page.getByRole("button", { name: "Next customer" }).click();
  await page.getByText("Grace #2").waitFor();
  await refused(page, errors, source, records);
  const probe = await terminal(page, errors, source, first, records);
  await detached(page, file, source, probe, hmr);
  checkModule(records, source.replace("Ada", "Future"));
  await preserved(before);
  assert.equal(await field.inputValue(), "rush");
  const counts = await page.evaluate(async () => {
    await customerFixture.close();
    return customerFixture.services.editor.counts();
  });
  assert.deepEqual(counts, [1, 1, 1, 1, 1, 1, 0]);
  await before.dispose();
  console.log("Customer repair, burst, refusal, terminal retirement and unsubscribe passed");
  await startupCheck(page, records, source, errors);
}
