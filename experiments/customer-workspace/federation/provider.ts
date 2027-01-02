import { deepStrictEqual, equal, ok, rejects } from "node:assert/strict";
import { type Browser, chromium, type Page, type Route } from "playwright-core";
import { approved, provider, providerBuild, records } from "./provider-build.js";
import type { Trusted } from "./provider-host.js";

const origin = "https://provider.invalid/";
type Asset = keyof typeof records.pins;
type Scenario = { trusted: Trusted; corrupt?: Asset; blocked?: Promise<void> };
const url = (id: string) => `${origin}${id}/entry.js`;

async function serve(route: Route, scenario: Scenario) {
  const request = route.request();
  if (request.method() !== "GET") return route.abort();
  if (request.url() === origin) return route.fulfill({ contentType: "text/html", body: "<!doctype html><body>" });
  const id = Object.keys(records.pins).find((key) => url(key) === request.url());
  if (!id || request.resourceType() !== "fetch") return route.abort();
  if (id === provider.id) await scenario.blocked;
  const body = Buffer.from(await Bun.file(`${id}-provider/entry.js`).arrayBuffer());
  if (scenario.corrupt === id) body[0] = 0;
  return route.fulfill({ contentType: "text/javascript", body });
}

async function check(
  page: Page,
  requests: string[],
  plugins: ("card" | "search")[],
  mounted: number,
  transfers: Asset[] = plugins.length ? [provider.id, ...plugins] : [],
  expected: Asset[] = plugins.length ? [provider.id, ...plugins] : [],
) {
  const actual = await page.evaluate(() => ({
    ...window.providerProbe.state,
    roots: document.querySelectorAll("main").length,
    globals: Object.entries({ card: window.card, search: window.search, labelProvider: window.labelProvider })
      .filter(([, value]) => value)
      .map(([key]) => key),
    elements: document.querySelectorAll("script[src]").length,
  }));
  const { scripts, identities, revoked, registrations, pending, roots, globals, elements } = actual;
  equal(actual.mounted, mounted);
  deepStrictEqual(requests.slice().sort(), [origin, ...transfers.map(url)].sort());
  deepStrictEqual(scripts.slice().sort(), expected.slice().sort());
  equal(scripts[0], expected[0]);
  deepStrictEqual(globals.sort(), expected.sort());
  deepStrictEqual(identities.sort(), plugins.slice().sort());
  const count = plugins.length;
  deepStrictEqual([actual.inits, actual.gets, actual.factories, actual.cached], [count, count * 2, count * 2, count]);
  deepStrictEqual([revoked, registrations, pending, roots, elements], [scripts.length, Number(expected.length > 1), 0, mounted, 0]);
}

async function realm(browser: Browser, host: string, scenario: Scenario, test: (page: Page, requests: string[]) => Promise<void>) {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(4000);
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => requests.push(request.url()));
  await page.route("**/*", (route) => serve(route, scenario));
  try {
    await page.goto(origin);
    await page.addScriptTag({ content: host });
    await page.evaluate((trusted) => {
      window.discover(trusted);
    }, scenario.trusted);
    await check(page, requests, [], 0);
    await test(page, requests);
    const closed = await page.evaluate(() => {
      window.providerProbe.close();
      return window.providerProbe.state;
    });
    deepStrictEqual([closed.pending, closed.mounted], [0, 0]);
    equal(await page.locator("main, script[src]").count(), 0);
    deepStrictEqual(errors, []);
    console.log("requests after discovery", requests.slice(1));
  } finally {
    await page.close();
  }
}

async function search(page: Page, value: string) {
  await page.getByRole("textbox").fill(value);
  await page.getByRole("textbox", { name: `Customer: ${value}`, exact: true }).waitFor();
}

async function sequential(page: Page, requests: string[]) {
  await page.evaluate(() => window.providerProbe.demand("search"));
  await search(page, "Grace");
  await check(page, requests, ["search"], 1);
  await page.evaluate(() => window.providerProbe.demand("card"));
  await page.getByRole("button", { name: "Customer: Ada", exact: true }).click();
  await page.getByRole("button", { name: "Customer: Ada (3 characters)", exact: true }).waitFor();
  await check(page, requests, ["search", "card"], 2);
  await page.evaluate(() => window.providerProbe.retire("card"));
  equal(await page.getByRole("button").count(), 0);
  equal(await page.getByRole("textbox").inputValue(), "Grace");
  await search(page, "Lin");
  await check(page, requests, ["search", "card"], 1);
  await page.evaluate(async () => {
    await window.providerProbe.demand("card");
    await window.providerProbe.demand("search");
  });
  await page.getByRole("button", { name: "Customer: Ada", exact: true }).waitFor();
  await check(page, requests, ["search", "card"], 2);
}

async function concurrent(browser: Browser, host: string, mode: "both" | "cancel" | "close") {
  const gate = Promise.withResolvers<void>();
  await realm(browser, host, { trusted: approved, blocked: gate.promise }, async (page, requests) => {
    const requested = page.waitForRequest(url(provider.id));
    const results = page.evaluate(async () => {
      const { providerProbe: probe } = window;
      const values = await Promise.allSettled([probe.demand("card"), probe.demand("search")]);
      return values.map((value) => (value.status === "fulfilled" ? "ok" : String(value.reason)));
    });
    try {
      await requested;
      equal(await page.evaluate(() => window.providerProbe.state.pending), 2);
      if (mode === "close") {
        await page.evaluate(() => window.providerProbe.close());
        deepStrictEqual(await results, ["Error: cancelled", "Error: cancelled"]);
        await check(page, requests, [], 0, [provider.id]);
        return;
      }
      if (mode === "cancel") {
        await page.evaluate(() => window.providerProbe.retire("card"));
        await page.waitForFunction(() => window.providerProbe.state.pending === 1);
      }
    } finally {
      gate.resolve();
    }
    const cancel = mode === "cancel";
    deepStrictEqual(await results, [cancel ? "Error: cancelled" : "ok", "ok"]);
    await search(page, "Ada");
    if (!cancel) await page.getByRole("button", { name: "Customer: Ada" }).waitFor();
    await check(page, requests, cancel ? ["search"] : ["search", "card"], cancel ? 1 : 2);
  });
}

type Cancellation = "provider-close" | "search-close" | "retire" | "replace";

async function afterInsertion(mode: Cancellation) {
  const probe = window.providerProbe;
  const target = mode === "provider-close" ? "labelProvider" : "search";
  let replacement: Promise<void> | undefined;
  const observer = new MutationObserver(() => {
    if (probe.state.scripts.at(-1) !== target) return;
    observer.disconnect();
    if (mode === "retire" || mode === "replace") {
      probe.retire("search");
      if (mode === "replace") replacement = probe.demand("search");
    } else {
      probe.close();
    }
  });
  observer.observe(document.head, { childList: true });
  const result = await probe.demand("search").then(() => "unexpected success", String);
  const pending = probe.state.pending;
  await replacement;
  return { result, pending };
}

async function cancellation(browser: Browser, host: string, mode: Cancellation) {
  await realm(browser, host, { trusted: approved }, async (page, requests) => {
    const outcome = await page.evaluate(afterInsertion, mode);
    deepStrictEqual(outcome, { result: "Error: cancelled", pending: Number(mode === "replace") });
    const transfers: Asset[] = [provider.id, "search"];
    if (mode !== "replace") {
      await check(page, requests, [], 0, transfers, mode === "provider-close" ? [provider.id] : transfers);
    }
    if (mode === "provider-close" || mode === "search-close") {
      await rejects(
        page.evaluate(() => window.providerProbe.demand("search")),
        /cancelled/,
      );
      return;
    }
    if (mode === "retire") await page.evaluate(() => window.providerProbe.demand("search"));
    await search(page, "Grace");
    await check(page, requests, ["search"], 1);
  });
}

async function failures(browser: Browser, host: string) {
  const wrong = { ...records, provider: { ...provider, version: "2.0.0" } };
  const denied = { ...records, provider: { ...provider, sha256: records.pins.card.sha256 } };
  const cases: [Scenario, RegExp, Asset[]][] = [
    [{ trusted: records }, /missing provider/, []],
    [{ trusted: wrong }, /incompatible/, []],
    [{ trusted: denied }, /unapproved/, []],
    [{ trusted: approved, corrupt: provider.id }, /integrity/, [provider.id]],
    [{ trusted: approved, corrupt: "search" }, /integrity/, [provider.id, "search"]],
  ];
  for (const [scenario, reason, transfers] of cases) {
    await realm(browser, host, scenario, async (page, requests) => {
      await rejects(
        page.evaluate(() => window.providerProbe.demand("search")),
        reason,
      );
      await check(page, requests, [], 0, transfers);
    });
  }
}

await providerBuild();
const build = await Bun.build({ entrypoints: ["provider-host.ts"], target: "browser", format: "iife", define: { "process.env.NODE_ENV": '"production"' } });
const [output] = build.outputs;
ok(build.success && output && build.outputs.length === 1);
const host = await output.text();
ok(!host.includes(provider.key) && !host.includes("Customer: "));
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium" });
try {
  console.log("Chromium", browser.version(), "single host SHA-256", new Bun.CryptoHasher("sha256").update(host).digest("hex"));
  await realm(browser, host, { trusted: approved }, sequential);
  for (const mode of ["both", "cancel", "close"] as const) await concurrent(browser, host, mode);
  for (const mode of ["provider-close", "search-close", "retire", "replace"] as const) await cancellation(browser, host, mode);
  await failures(browser, host);
} finally {
  await browser.close();
}
