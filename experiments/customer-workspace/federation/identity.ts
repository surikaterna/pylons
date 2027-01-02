import { deepStrictEqual, equal, ok, rejects } from "node:assert/strict";
import { type Browser, chromium, type Page } from "playwright-core";
import { approvals } from "./identity-build.js";
import type { Approval } from "./identity-host.js";

type Plugin = Approval["plugin"];
const origin = "https://identity.invalid/";
const providerFirst: Plugin[] = ["card", "search"];
const consumerFirst: Plugin[] = ["search", "card"];

async function realm(browser: Browser, host: string, test: (page: Page) => Promise<void>) {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(4000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    if (route.request().url() === origin) return route.fulfill({ contentType: "text/html", body: "<!doctype html><body>" });
    errors.push(route.request().url());
    return route.abort();
  });
  try {
    await page.goto(origin);
    await page.addScriptTag({ content: host });
    await test(page);
    await page.evaluate(() => window.probe.close());
    equal(await page.locator("main > *, script[src]").count(), 0);
    deepStrictEqual(errors, []);
  } finally {
    await page.close();
  }
}

function run(page: Page, records: Approval[], order: Plugin[]) {
  return page.evaluate(({ records, order }) => window.probe.run(records, order), { records, order });
}

async function trace(page: Page, expected: Plugin[]) {
  const result = await page.evaluate(() => ({
    scripts: window.probe.scripts,
    initialized: window.probe.initialized,
    globals: [window.card, window.search].filter(Boolean).length,
  }));
  deepStrictEqual(result, { scripts: expected, initialized: expected, globals: expected.length });
}

async function interactive(page: Page, records: Approval[], order: Plugin[]) {
  await run(page, records, order);
  await trace(page, providerFirst);
  const first = page.locator("main > :first-child");
  await first.waitFor();
  equal(await first.evaluate((element) => element.tagName), order[0] === "card" ? "BUTTON" : "INPUT");
  await page.getByRole("button", { name: "Customer: Ada", exact: true }).click();
  await page.getByRole("textbox").fill("Grace");
  const detail = page.getByRole("button", { name: "Customer: Ada (3 characters)", exact: true });
  const query = page.getByRole("textbox", { name: "Customer: Grace", exact: true });
  await detail.waitFor();
  await query.waitFor();
  await run(page, records, [...order].reverse());
  await page.waitForFunction((tag) => document.querySelector("main")?.firstElementChild?.tagName === tag, order[0] === "card" ? "INPUT" : "BUTTON");
  equal(await query.inputValue(), "Grace");
  equal(await detail.count(), 1);
  await trace(page, providerFirst);
  console.log("identity, interaction and reuse", order);
}

async function matrix(browser: Browser, host: string, records: Approval[]) {
  const [card, search] = records;
  ok(card?.plugin === "card" && search?.plugin === "search");
  const incompatible = { ...card, provides: card.provides.map((item) => ({ ...item, version: "2.0.0" })) };
  const unrelated = { ...card, provides: card.provides.map((item) => ({ ...item, key: "unrelated" })) };
  const corrupt = { ...search, body: `A${search.body.slice(1)}` };
  ok(corrupt.body !== search.body);
  const negatives: [string, Approval[], RegExp][] = [
    ["missing", [search], /provider/],
    ["wrong key", [unrelated, search], /provider/],
    ["incompatible", [incompatible, search], /provider/],
    ["corrupt", [card, corrupt], /integrity/],
  ];
  for (const [name, approved, reason] of negatives) {
    await realm(browser, host, async (page) => {
      await rejects(run(page, approved, consumerFirst), reason);
      await trace(page, []);
      console.log(name, "rejected before execution");
    });
  }
  for (const order of [consumerFirst, providerFirst]) await realm(browser, host, (page) => interactive(page, records, order));
}

const records = await approvals();
const build = await Bun.build({ entrypoints: ["identity-host.ts"], target: "browser", format: "iife", define: { "process.env.NODE_ENV": '"production"' } });
const [output] = build.outputs;
ok(build.success && output && build.outputs.length === 1);
const host = await output.text();
for (const record of records) for (const { key } of record.provides) ok(!host.includes(key));
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium" });
try {
  console.log("Chromium", browser.version(), "single host SHA-256", new Bun.CryptoHasher("sha256").update(host).digest("hex"));
  await matrix(browser, host, records);
} finally {
  await browser.close();
}
