import { deepStrictEqual, equal, ok, rejects } from "node:assert/strict";
import { chromium, type Page, type Route } from "playwright-core";
import { cardPins, chunksBuild } from "./chunks-build.js";
import { approvals } from "./identity-build.js";
import type { Approval } from "./identity-host.js";
import { button, expanded, initial } from "./interaction.js";

const origin = "https://rollback.invalid/";
const current = `${origin}current`;
const previous = `${origin}previous`;
const urls = cardPins.map(({ file }) => `${origin}card/${file}`);
const detail = `${origin}card/844.js`;

async function bundle(entry: string) {
  const build = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    define: { "process.env.NODE_ENV": '"production"', CARD_APPROVALS: JSON.stringify(cardPins) },
  });
  const [output] = build.outputs;
  ok(build.success && output && build.outputs.length === 1);
  return output.text();
}

async function serve(route: Route, requests: string[], fault?: "tamper" | Promise<void>) {
  const request = route.request();
  const url = request.url();
  requests.push(url);
  if (request.method() !== "GET") return route.abort();
  if (url === current || url === previous) return route.fulfill({ contentType: "text/html", body: "<!doctype html><body>" });
  const pin = cardPins[urls.indexOf(url)];
  if (!pin || request.resourceType() !== "fetch") return route.abort();
  const body = Buffer.from(await Bun.file(`chunks/${pin.file}`).arrayBuffer());
  if (url === detail && fault === "tamper") body[0] = 0;
  else if (url === detail) await fault;
  return route.fulfill({ contentType: "text/javascript", body });
}

async function fresh(page: Page, url: string, host: string) {
  await page.goto(url);
  const names = ["card", "search", "webpackChunkcard", "loadApprovedCardChunk", "chunksProbe", "probe"];
  deepStrictEqual(await page.evaluate((keys) => keys.filter((key) => key in window), names), []);
  equal(await page.locator("main, button, script").count(), 0);
  await page.addScriptTag({ content: host });
}

async function start(page: Page, host: string) {
  await fresh(page, current, host);
  await page.evaluate(() => window.chunksProbe.start());
  await button(page, initial).waitFor();
}

async function ownership(page: Page) {
  await page.evaluate(async () => {
    const peer: Window = window.opener;
    async function read(realm: Window) {
      const container = realm.card;
      if (!container) throw Error("missing container");
      const refs = (await container.get("./identity"))();
      const view = (await container.get("./customer"))();
      return [container, refs, refs.useState, refs.jsx, refs.label, view, view.Card];
    }
    const local = await read(window);
    const remote = await read(peer);
    const again = await read(window);
    const other = await read(peer);
    local.forEach((value, i) => {
      if (!value || !remote[i] || value === remote[i] || value !== again[i] || remote[i] !== other[i]) throw Error(`ownership ${i}`);
    });
  });
}

async function integrityFailure(page: Page, survivor: Page) {
  await button(page, initial).click();
  await page.waitForFunction(() => window.chunksProbe.trace.rejected === 1);
  const trace = await page.evaluate(() => window.chunksProbe.trace);
  equal(trace.failure, "integrity");
  deepStrictEqual(trace.scripts, [509, 659, 603]);
  equal(trace.revoked, 3);
  await button(survivor, initial).click();
  await button(survivor, expanded).waitFor();
  equal(await button(page, initial).isVisible(), true);
  await page.evaluate(() => window.chunksProbe.close());
  equal(await page.locator("main, button, script[src]").count(), 0);
}

async function withdraw(page: Page, survivor: Page) {
  await Promise.all([page.waitForRequest(detail), button(page, initial).click()]);
  equal(await button(page, initial).isVisible(), true);
  // close removes the normal click rejection observer. Account for the outstanding webpack import here.
  await page.evaluate(() => {
    const failure = Promise.withResolvers<void>();
    function observe(event: PromiseRejectionEvent) {
      const reason: unknown = event.reason;
      if (!(reason instanceof Error) || reason.name !== "ChunkLoadError" || !reason.message.startsWith("Loading chunk 844 failed.")) return;
      event.preventDefault();
      failure.resolve();
    }
    window.addEventListener("unhandledrejection", observe, { once: true });
    window.chunksProbe.close();
    return failure.promise;
  });
  const trace = await page.evaluate(() => window.chunksProbe.trace);
  equal(trace.failure, "cancelled");
  deepStrictEqual(trace.scripts, [509, 659, 603]);
  equal(trace.revoked, 3);
  equal(await page.locator("main, button, script[src]").count(), 0);
  await button(survivor, expanded).click();
}

function runPrevious(page: Page, record: Approval) {
  return page.evaluate((record) => window.probe.run([record], ["card"]), record);
}

async function rollback(page: Page, host: string, record: Approval) {
  await button(page, initial).click();
  await button(page, expanded).waitFor();
  const trace = await page.evaluate(() => window.chunksProbe.trace);
  deepStrictEqual(trace.scripts, [509, 659, 603, 844]);
  equal(trace.revoked, 4);
  const original = await page.evaluateHandle(() => window.card);
  await page.evaluate(() => window.chunksProbe.close());
  await rejects(
    page.evaluate(() => window.loadApprovedCardChunk(844)),
    /denied/,
  );
  await page.addScriptTag({ content: host });
  await rejects(runPrevious(page, record), /occupied/);
  ok(await original.evaluate((card) => card === window.card));
  deepStrictEqual(await page.evaluate(() => window.probe.scripts), []);
  await page.evaluate(() => window.probe.close());
  equal(await page.locator("main > *, script[src]").count(), 0);
  await original.dispose();

  await fresh(page, previous, host);
  await runPrevious(page, record);
  await button(page, initial).click();
  await button(page, expanded).waitFor();
  await runPrevious(page, record);
  await button(page, expanded).click();
  await ownership(page);
  const state = await page.evaluate(() => ({
    scripts: window.probe.scripts,
    initialized: window.probe.initialized,
    leaked: "chunksProbe" in window || "loadApprovedCardChunk" in window || "webpackChunkcard" in window,
  }));
  deepStrictEqual(state, { scripts: ["card"], initialized: ["card"], leaked: false });
  equal(await page.locator("main, button").count(), 2);
  await page.evaluate(() => window.probe.close());
  equal(await page.locator("main > *, button, script[src]").count(), 0);
}

async function exercise(survivor: Page, popup: Page, host: string, old: string, record: Approval) {
  const first: string[] = [];
  const second: string[] = [];
  const held = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  let tamper = true;
  await survivor.route("**/*", (route) => serve(route, first));
  await popup.route("**/*", async (route) => {
    const fault = tamper ? "tamper" : held.promise;
    await serve(route, second, fault);
    if (fault === held.promise && route.request().url() === detail) released.resolve();
  });
  await Promise.all([start(survivor, host), start(popup, host)]);
  const original = await survivor.evaluateHandle(() => window.card);
  await ownership(popup);
  await integrityFailure(popup, survivor);
  tamper = false;
  try {
    await start(popup, host);
    await withdraw(popup, survivor);
  } finally {
    held.resolve();
  }
  await released.promise;
  equal(await popup.locator("main, button, script[src]").count(), 0);
  await start(popup, host);
  await ownership(popup);
  await rollback(popup, old, record);
  await popup.close();
  await button(survivor, expanded).click();
  ok(await original.evaluate((card) => card === window.card));
  await original.dispose();
  const trace = await survivor.evaluate(() => window.chunksProbe.trace);
  deepStrictEqual(trace, { clicks: 3, scripts: [509, 659, 603, 844], revoked: 4, failure: "", rejected: 0 });
  await survivor.evaluate(() => window.chunksProbe.close());
  equal(await survivor.locator("main, button, script[src]").count(), 0);
  deepStrictEqual(first, [current, ...urls]);
  deepStrictEqual(second, [current, ...urls, current, ...urls, current, ...urls, previous]);
}

await chunksBuild();
const [card] = await approvals();
ok(card?.plugin === "card");
const host = await bundle("chunks-host.ts");
const old = await bundle("identity-host.ts");
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium" });
try {
  const context = await browser.newContext({ serviceWorkers: "block" });
  context.setDefaultTimeout(5000);
  const errors: string[] = [];
  context.on("weberror", (error) => errors.push(error.error().message));
  const survivor = await context.newPage();
  const [popup] = await Promise.all([survivor.waitForEvent("popup"), survivor.evaluate(() => void window.open("about:blank"))]);
  equal(context.pages().length, 2);
  await exercise(survivor, popup, host, old, card);
  await context.close();
  equal(context.pages().length, 0);
  deepStrictEqual(errors, []);
  console.log("Chromium", browser.version(), "realm ownership, withdrawal, survivor and fresh-document B1 rollback passed");
} finally {
  await browser.close();
}
