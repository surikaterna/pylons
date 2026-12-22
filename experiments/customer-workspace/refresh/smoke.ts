import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import { benchmark, painted } from "./benchmark";
import { customerCheck } from "./customer-check";
import { debugCheck } from "./debug-check";
import { isolation } from "./isolation";
import { recoveryCheck } from "./recovery-check";
import { reloadCheck } from "./reload-check";
import { serviceCheck } from "./service-check";
import type { Watcher } from "./watch";

export async function smoke(url: string, file: string, records: Watcher | undefined, mode: string | undefined) {
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium" });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => {
      console.error(error);
      errors.push(error.message);
    });
    page.on("response", (response) => {
      if (response.status() < 400) return;
      console.error(response.status(), response.url());
      errors.push(response.url());
    });
    await page.route("**/*", (route) => (route.request().url().startsWith(url) ? route.continue() : route.abort()));
    const socket = page.waitForEvent("websocket");
    const connected = page.waitForEvent("console", (message) => message.text().includes("[vite] connected"));
    const navigation = performance.now();
    await page.goto(url);
    await connected;
    if (mode === "benchmark") {
      await painted(page.getByText("Ada #1", { exact: true }));
      console.log("Cold navigation to connected + initial customer paint proxy ms", performance.now() - navigation);
    }
    const hmr = await socket;
    await isolation(url, hmr.url());
    if (records && mode === "benchmark") await benchmark(page, file, records);
    else if (records && mode === "recovery") await recoveryCheck(page, file, records, errors, hmr);
    else if (records && mode === "reload") await reloadCheck(page, file, records, errors, hmr);
    else if (records && mode === "debug") await debugCheck(page, records);
    else if (records && mode === "service") await serviceCheck(page, records);
    else if (records) await customerCheck(page, file);
    else await counter(page, file);
    assert.deepEqual(errors, []);
    console.log("Chromium", browser.version(), "live refresh passed");
  } finally {
    await browser.close();
  }
}

async function counter(page: Page, file: string) {
  await page.getByRole("button", { name: "Before: 0" }).click();
  await page.getByRole("button", { name: "Before: 1" }).waitFor();
  const before = await page.evaluateHandle(() => ({ document, fixtureRoot, button: document.querySelector("button") }));
  writeFileSync(file, readFileSync(file, "utf8").replace("Before:", "After:"));
  await page.getByRole("button", { name: "After: 1" }).click();
  await page.getByRole("button", { name: "After: 2" }).waitFor();
  assert(await before.evaluate((old) => old.document === document && old.fixtureRoot === fixtureRoot && old.button === document.querySelector("button")));
}
