import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import { isolation } from "../../refresh/isolation";
import { button, expanded, initial, interaction } from "../interaction";
import { serveCard } from "./server";

async function refresh(page: Page) {
  const before = await button(page, expanded).evaluateHandle((node) => ({ node, document }));
  assert(await before.evaluate(({ node }) => node === document.activeElement));
  const file = `${import.meta.dir}/../fixtures/card.tsx`;
  assert.equal(import.meta.dir, `${process.cwd()}/experiments/customer-workspace/federation/parity`);
  const source = readFileSync(file, "utf8");
  const edited = source.replace("{label(name)}", "Edited: {label(name)}");
  assert.notEqual(source, edited);
  writeFileSync(file, edited);
  const updated = button(page, `Edited: ${expanded}`);
  await updated.waitFor();
  assert(await before.evaluate((old) => old.document === document && old.node === document.activeElement && old.node === document.querySelector("button")));
  await updated.click();
  assert.equal(await page.evaluate(() => window.devCard.clicks), 4);
  await page.evaluate(() => window.devCard.close());
  assert.equal(await page.locator("main, button").count(), 0);
}

async function exercise(page: Page, url: string) {
  const detail = `${url}fixtures/detail.ts`;
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) errors.push(response.url());
  });
  await page.route("**/*", async (route) => {
    const target = route.request().url();
    requests.push(target);
    if (!target.startsWith(url)) return route.abort();
    if (target === detail) await page.waitForFunction(() => window.devCard.clicks === 2);
    return route.continue();
  });
  const [socket] = await Promise.all([
    page.waitForEvent("websocket"),
    page.waitForEvent("console", (message) => message.text().includes("[vite] connected")),
    page.goto(url),
  ]);
  await isolation(url, socket.url());
  await button(page, initial).waitFor();
  assert.equal(await page.evaluate(() => Reflect.get(window, "devSites")), 2);
  assert(!requests.includes(detail) && requests.includes(`${url}fixtures/label.ts`));
  await interaction(page, detail, async () => assert.equal(await page.evaluate(() => window.devCard.clicks), 1));
  await refresh(page);
  assert.equal(requests.filter((target) => target.startsWith(detail)).length, 1);
  assert(requests.some((target) => target.startsWith(`${url}fixtures/card.tsx?t=`)));
  assert.deepEqual(errors, []);
}

await serveCard(async (url) => {
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium" });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    await exercise(page, url);
    console.log("Chromium", browser.version(), "Card Fast Refresh retained state, focus, button and document");
  } finally {
    await browser.close();
  }
});
