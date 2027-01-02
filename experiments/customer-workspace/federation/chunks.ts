import { deepStrictEqual, equal, ok, rejects } from "node:assert/strict";
import { type Browser, chromium, type Page, type Route } from "playwright-core";
import { cardPins, chunksBuild } from "./chunks-build.js";
import { button, expanded, initial, interaction } from "./interaction.js";

const origin = "https://chunks.invalid/";
const urls = cardPins.map(({ file }) => `${origin}card/${file}`);
const reasons = { missing: "response", tamper: "integrity", overflow: "overflow", redirect: "Failed to fetch", cancel: "cancelled" };
type Fault = "missing" | "tamper" | "overflow" | "redirect" | "cancel";
type Scenario = { index: number; fault: Fault } | undefined;

async function serve(route: Route, page: Page, scenario: Scenario) {
  const request = route.request();
  if (request.method() !== "GET") return route.abort();
  if (request.url() === origin) return route.fulfill({ contentType: "text/html", body: "<!doctype html><body>" });
  const index = urls.indexOf(request.url());
  const pin = cardPins[index];
  if (!pin || request.resourceType() !== "fetch") return route.abort();
  const fault = scenario?.index === index ? scenario.fault : undefined;
  if (fault === "missing") return route.fulfill({ status: 404 });
  if (fault === "redirect") return route.fulfill({ status: 302, headers: { location: `${origin}other.js` } });
  if (fault === "cancel") {
    await page.evaluate(() => window.chunksProbe.cancel());
    return route.abort();
  }
  if (!scenario && pin.phase === "deferred") await page.waitForFunction(() => window.chunksProbe.trace.clicks === 2);
  const bytes = Buffer.from(await Bun.file(`chunks/${pin.file}`).arrayBuffer());
  if (fault === "tamper") bytes[0] = 0;
  const body = fault === "overflow" ? Buffer.concat([bytes, Buffer.of(0)]) : bytes;
  return route.fulfill({ contentType: "text/javascript", body });
}

async function state(page: Page, scripts: number[], clicks: number, failure = "") {
  const actual = await page.evaluate(() => ({
    ...window.chunksProbe.trace,
    container: Boolean(window.card),
    registrations: window.webpackChunkcard?.length,
    elements: document.querySelectorAll("script[src]").length,
  }));
  deepStrictEqual(actual, {
    scripts,
    revoked: scripts.length,
    clicks,
    failure,
    rejected: failure ? 1 : 0,
    container: scripts.length > 0,
    registrations: scripts.length ? scripts.length - 1 : undefined,
    elements: 0,
  });
}

async function exercise(page: Page, requests: string[], fault: Fault | undefined) {
  const startup = [509, 659, 603];
  await button(page, initial).waitFor();
  for (const id of [509, 603, 659, 844, 980, 999]) {
    await rejects(
      page.evaluate((id) => window.loadApprovedCardChunk(id), id),
      /denied/,
    );
  }
  await state(page, startup, 0);
  deepStrictEqual(requests, [origin, ...urls.slice(0, 3)]);
  const detail = `${origin}card/844.js`;
  if (fault) {
    await Promise.all([page.waitForRequest(detail), button(page, initial).click()]);
    await page.waitForFunction(() => window.chunksProbe.trace.rejected === 1);
    await state(page, startup, 1, reasons[fault]);
    equal(await button(page, initial).isVisible(), true);
    return;
  }
  await interaction(page, detail, () => state(page, startup, 1));
  await page.evaluate(() => window.loadApprovedCardChunk(844));
  await state(page, [...startup, 844], 3);
  equal(await button(page, expanded).isVisible(), true);
}

async function run(browser: Browser, host: string, scenario?: Scenario) {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(4000);
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => requests.push(request.url()));
  await page.route("**/*", (route) => serve(route, page, scenario));
  try {
    await page.goto(origin);
    await page.addScriptTag({ content: host });
    if (!scenario) await occupied(page);
    const start = page.evaluate(() => window.chunksProbe.start());
    if (scenario && scenario.index < 3) {
      await rejects(start, new RegExp(reasons[scenario.fault]));
      await state(page, [], 0);
      equal(await page.locator("main > *").count(), 0);
    } else {
      await start;
      await exercise(page, requests, scenario?.fault);
    }
    await page.evaluate(() => window.chunksProbe.close());
    equal(await page.locator("main, script[src]").count(), 0);
    deepStrictEqual(requests, [origin, ...urls.slice(0, (scenario?.index ?? 3) + 1)]);
    deepStrictEqual(errors, []);
    console.log(scenario ? `${cardPins[scenario.index]?.file}: ${scenario.fault} rejected` : "concurrent + repeat", requests.length, "requests");
  } finally {
    await page.close();
  }
}

async function occupied(page: Page) {
  for (const key of ["card", "webpackChunkcard", "loadApprovedCardChunk"]) {
    await page.evaluate((key) => {
      Object.defineProperty(window, key, { configurable: true, value: "reserved" });
    }, key);
    await rejects(
      page.evaluate(() => window.chunksProbe.start()),
      /occupied/,
    );
    ok(await page.evaluate((key) => Reflect.get(window, key) === "reserved" && Reflect.deleteProperty(window, key), key));
  }
}

await chunksBuild();
deepStrictEqual(
  cardPins.map(({ phase, id }) => [phase, id]),
  [
    ["entry", 509],
    ["startup", 603],
    ["startup", 659],
    ["deferred", 844],
  ],
);
const build = await Bun.build({
  entrypoints: ["chunks-host.ts"],
  target: "browser",
  format: "iife",
  define: { "process.env.NODE_ENV": '"production"', CARD_APPROVALS: JSON.stringify(cardPins) },
});
const [output] = build.outputs;
ok(build.success && output && build.outputs.length === 1);
const host = await output.text();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium" });
try {
  console.log("Chromium", browser.version(), "host SHA-256", new Bun.CryptoHasher("sha256").update(host).digest("hex"));
  await run(browser, host);
  for (const index of process.argv[2] === "parity" ? [] : [0, 1, 2, 3]) {
    for (const fault of ["missing", "tamper", "overflow", "redirect", "cancel"] as const) await run(browser, host, { index, fault });
  }
} finally {
  await browser.close();
}
