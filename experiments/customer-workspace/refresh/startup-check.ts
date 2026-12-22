import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import type { Page } from "playwright-core";
import { changed } from "./service-check";
import { editable, type Watcher } from "./watch";

// Observe delivery inside Vite, not just receipt of a socket frame. The real
// services are still bundled and started by the unmodified bootstrap.
const monitor = `
  import { createHotContext } from "/@vite/client";
  import { start as original } from "/services.js?v=1";
  export * from "/services.js?v=1";
  const hot = createHotContext("/startup-probe");
  hot.on("customer:records", digest => document.documentElement.dataset.saved = digest);
  export async function start(...args) {
    const services = await original(...args);
    document.dispatchEvent(new CustomEvent("started", { detail: services }));
    return services;
  }
`;

async function observeShutdown(page: Page) {
  return page.evaluateHandle(() => {
    const requests: string[] = [];
    const closed = Promise.withResolvers<string[]>();
    function observe(services: typeof customerFixture.services) {
      const { trace, records, close } = services;
      const schedule = records.schedule;
      records.schedule = (digest) => {
        requests.push(digest);
        return schedule(digest);
      };
      const push = trace.push.bind(trace);
      trace.push = (...items) => {
        const count = push(...items);
        if (!items.includes("stop customers.records")) return count;
        trace.push = push;
        throw Error("Injected startup retirement fault");
      };
      services.close = async () => {
        await close();
        closed.resolve(trace);
      };
    }
    document.addEventListener("started", (event) => {
      if (event instanceof CustomEvent) observe(event.detail);
    });
    return { requests, closed: closed.promise };
  });
}

async function save(page: Page, records: Watcher, source: string) {
  const previous = records.latest();
  writeFileSync(editable, source);
  await page.waitForFunction((old) => {
    const saved = document.documentElement.dataset.saved;
    return saved && saved !== old;
  }, previous);
  assert.equal(await page.locator("html").getAttribute("data-saved"), records.latest());
}

async function holdInitial(page: Page, records: Watcher) {
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(/\/services\.js$/, (route) => route.fulfill({ contentType: "text/javascript", body: monitor }));
  await page.route(`**/records/${records.latest()}.js*`, async (route) => {
    requested.resolve();
    await release.promise;
    await route.continue();
  });
  const connected = page.waitForEvent("console", (message) => message.text().includes("[vite] connected"));
  await page.reload({ waitUntil: "commit" });
  await Promise.all([connected, requested.promise]);
  return release.resolve;
}

async function recover(page: Page, records: Watcher, source: string, errors: string[]) {
  const initial = records.latest();
  const release = await holdInitial(page, records);
  await save(page, records, source.replace("Ada", "RefusedStartup"));
  await page.route(`**/records/${records.latest()}.js*`, (route) => route.fulfill({ contentType: "text/javascript", body: 'throw Error("Refused import")' }));
  release();
  await page.getByText("Future #1").waitFor();
  assert.equal(errors.length, 1);
  assert(errors.shift()?.startsWith("Error: Records demand failed"));
  assert.equal(await page.evaluate(() => customerFixture.services.records.digest()), initial);
  await page.getByRole("button", { name: "Next customer" }).click();
  await page.getByText("Future #2").waitFor();
  await save(page, records, source.replace("Ada", "Recovered"));
  await changed(page, initial);
  await page.getByRole("button", { name: "Next customer" }).click();
  await page.getByText("Recovered #1").waitFor();
  await page.evaluate(() => customerFixture.close());
}

export async function startupCheck(page: Page, records: Watcher, source: string, errors: string[]) {
  await recover(page, records, source, errors);
  const release = await holdInitial(page, records);
  const probe = await observeShutdown(page);
  await save(page, records, source.replace("Ada", "Terminal"));
  const terminal = records.latest();
  const failed = page.waitForEvent("pageerror", (error) => error.message === "Records retirement failed");
  release();
  await failed;
  assert.equal(errors.shift(), "Records retirement failed");
  const trace = await probe.evaluate(({ closed }) => closed);
  assert.deepEqual(trace.slice(-4), ["stop customers.records", "cleanup-failed", "stop customers.records", "stop customers.warmup"]);
  await save(page, records, source.replace("Ada", "Detached"));
  assert.deepEqual(await probe.evaluate(({ requests }) => requests), [terminal]);
  assert(await page.evaluate(() => !globalThis.customerFixture && !document.querySelector("main")?.childElementCount));
  await probe.dispose();
  console.log("Startup refusal, subsequent save, terminal shutdown and detach passed");
}
