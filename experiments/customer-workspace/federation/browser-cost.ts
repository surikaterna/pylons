import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright-core";
import { cardPins, chunksBuild } from "./chunks-build.js";
import { button, expanded, initial } from "./interaction.js";
import { approved, providerBuild } from "./provider-build.js";

type Profile = "D1" | "C1";
const trials = 7;
const shell = '<!doctype html><link rel="icon" href="data:,"><body><script src="/host.js"></script>';
const metadata = JSON.stringify(approved);

function asset(input: Buffer, type = "text/javascript") {
  const body = execFileSync("/usr/bin/gzip", ["-n", "-9", "-c"], { input });
  const sha256 = new Bun.CryptoHasher("sha256").update(input).digest("hex");
  return { body, type, sha256, encoded: body.length, decoded: input.length };
}

async function fixtures(profile: Profile) {
  const define: Record<string, string> = { "process.env.NODE_ENV": '"production"' };
  if (profile === "C1") define.CARD_APPROVALS = JSON.stringify(cardPins);
  const entrypoints = [profile === "D1" ? "provider-host.ts" : "chunks-host.ts"];
  const build = await Bun.build({ entrypoints, target: "browser", format: "iife", define });
  const [output] = build.outputs;
  ok(build.success && output && build.outputs.length === 1);
  const assets = new Map([
    ["/", asset(Buffer.from(shell), "text/html")],
    ["/host.js", asset(Buffer.from(await output.arrayBuffer()))],
  ]);
  if (profile === "D1") {
    assets.set("/approved.json", asset(Buffer.from(metadata), "application/json"));
    for (const id of Object.keys(approved.pins)) assets.set(`/${id}/entry.js`, asset(readFileSync(`${id}-provider/entry.js`)));
  } else {
    for (const pin of cardPins) assets.set(`/card/${pin.file}`, asset(readFileSync(`chunks/${pin.file}`)));
  }
  for (const [path, { encoded, decoded, sha256 }] of assets) console.log(profile, path, encoded, decoded, sha256);
  return assets;
}

function loopback(assets: Awaited<ReturnType<typeof fixtures>>) {
  const hits: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname, search } = new URL(request.url);
      hits.push(request.method === "GET" ? pathname + search : request.method);
      const file = assets.get(pathname);
      if (!file || request.method !== "GET" || search) return new Response(null, { status: 404 });
      return new Response(file.body, {
        headers: {
          "Content-Type": file.type,
          "Content-Encoding": "gzip",
          "Cache-Control": pathname.endsWith(".js") ? "private, max-age=3600" : "no-store",
        },
      });
    },
  });
  return { server, assets, hits };
}

type Site = ReturnType<typeof loopback>;

// Cross-check the browser's body counters against actual GETs, including navigation.
async function traffic(page: Page, site: Site, paths: string[], fresh: boolean) {
  const entries = await page.evaluate(() =>
    performance
      .getEntries()
      .filter((entry): entry is PerformanceResourceTiming => entry instanceof PerformanceResourceTiming && entry.name.startsWith(location.origin))
      .map((entry) => ({
        path: new URL(entry.name).pathname,
        encoded: entry.encodedBodySize,
        decoded: entry.decodedBodySize,
        cached: entry.transferSize === 0,
      })),
  );
  const expected = paths.map((path) => {
    const file = site.assets.get(path);
    ok(file);
    return { path, encoded: file.encoded, decoded: file.decoded, cached: fresh && path === "/host.js" };
  });
  deepStrictEqual(entries, expected);
  deepStrictEqual(
    site.hits,
    expected.filter((item) => !item.cached).map((item) => item.path),
  );
}

type Step = "card" | "search" | "lazy" | "detail";

async function observe(step: Step) {
  const done = Promise.withResolvers<number>();
  const observer = new MutationObserver(() => {
    const target = document.querySelector(step === "search" ? 'input[aria-label="Customer: "]' : "button");
    const text = step === "detail" ? "Customer: Ada (3 characters)" : "Customer: Ada";
    if (!target || (step !== "search" && target.textContent !== text)) return;
    const end = performance.now();
    observer.disconnect();
    done.resolve(end - start);
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  const timeout = setTimeout(() => done.reject(Error(`missing ${step}`)), 4000);
  let start = performance.now();
  if (step === "detail") {
    document.addEventListener(
      "click",
      () => {
        start = performance.now();
      },
      { once: true, capture: true },
    );
    performance.mark("armed");
  } else if (step === "lazy") await window.chunksProbe.start();
  else await window.providerProbe.demand(step);
  const elapsed = await done.promise;
  clearTimeout(timeout);
  return elapsed;
}

function measure(page: Page, step: Step) {
  return page.evaluate<number, Step>(observe, step);
}

async function detail(page: Page) {
  const [elapsed] = await Promise.all([
    measure(page, "detail"),
    page.waitForFunction(() => performance.getEntriesByName("armed").length === 1).then(() => button(page, initial).click()),
  ]);
  return elapsed;
}

async function sequence(page: Page, site: Site, profile: Profile, fresh: boolean) {
  const paths = ["/", "/host.js"];
  const check = (...more: string[]) => {
    paths.push(...more);
    return traffic(page, site, paths, fresh);
  };
  await page.goto(site.server.url.href);
  if (profile === "D1") {
    equal(await page.evaluate(async () => (await fetch("/approved.json")).text()), metadata);
    await page.evaluate((records) => {
      window.discover(records);
    }, approved);
    paths.push("/approved.json");
  }
  await check();
  const first = await measure(page, profile === "D1" ? "card" : "lazy");
  await button(page, initial).waitFor();
  if (profile === "D1") {
    await check("/labelProvider/entry.js", "/card/entry.js");
    const search = await measure(page, "search");
    await page.getByRole("textbox").waitFor();
    await check("/search/entry.js");
    await page.evaluate(() => window.providerProbe.retire("card"));
    equal(await page.getByRole("button").count(), 0);
    const remount = await measure(page, "card");
    await button(page, initial).waitFor();
    await check();
    return { first, search, remount };
  }
  await check("/card/entry.js", "/card/603.js", "/card/659.js");
  const expand = await detail(page);
  await check("/card/844.js");
  await button(page, expanded).click();
  await page.evaluate(() => window.loadApprovedCardChunk(844));
  equal(await button(page, expanded).isVisible(), true);
  await check();
  return { first, expand };
}

async function cleanup(page: Page, profile: Profile) {
  const result = await page.evaluate((profile) => {
    if (profile === "D1") {
      window.providerProbe.close();
      const { mounted, pending, scripts, revoked, registrations } = window.providerProbe.state;
      return [mounted, pending, scripts.length, revoked, registrations];
    }
    window.chunksProbe.close();
    const { clicks, rejected, scripts, revoked } = window.chunksProbe.trace;
    return [clicks, rejected, scripts.length, revoked];
  }, profile);
  deepStrictEqual(result, profile === "D1" ? [0, 0, 3, 3, 1] : [2, 0, 4, 4]);
  equal(await page.locator("main, script[src^='blob:']").count(), 0);
}

async function pair(browser: Browser, site: Site, profile: Profile, samples: Map<string, number[]>) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const errors: string[] = [];
  context.setDefaultTimeout(4000);
  context.on("weberror", (event) => errors.push(event.error().message));
  try {
    for (const fresh of [false, true]) {
      const page = await context.newPage();
      site.hits.length = 0;
      const timings = await sequence(page, site, profile, fresh);
      await cleanup(page, profile);
      await page.close();
      deepStrictEqual(errors, []);
      for (const [phase, ms] of Object.entries(timings)) {
        const key = `${fresh ? "fresh" : "cold"} ${phase}`;
        const row = samples.get(key) ?? [];
        row.push(Number(ms.toFixed(1)));
        samples.set(key, row);
      }
    }
  } finally {
    await context.close();
  }
}

async function run(browser: Browser, profile: Profile) {
  const site = loopback(await fixtures(profile));
  const samples = new Map<string, number[]>();
  try {
    for (let i = 0; i < trials; i++) await pair(browser, site, profile, samples);
    for (const [key, raw] of samples) {
      equal(raw.length, trials);
      const sorted = raw.toSorted((a, b) => a - b);
      const percentile = (p: number) => sorted[Math.ceil(trials * p) - 1];
      console.log(profile, key, JSON.stringify({ raw, median: percentile(0.5), p95: percentile(0.95) }));
    }
  } finally {
    await site.server.stop(true);
  }
}

equal(execFileSync("/usr/bin/gzip", ["--version"], { encoding: "utf8" }).split("\n")[0], "gzip 1.15");
await providerBuild();
await chunksBuild();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium" });
try {
  console.log("Chromium", browser.version(), "gzip / decoded bytes / SHA-256");
  await run(browser, "D1");
  await run(browser, "C1");
} finally {
  await browser.close();
}
