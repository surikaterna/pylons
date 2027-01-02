import { deepStrictEqual, equal, ok, rejects } from "node:assert/strict";
import { type Browser, chromium, type Page, type Route } from "playwright-core";
import { identityBuild, pins } from "./identity-build.js";

const origin = "https://resources.invalid/";
const sheet = `${origin}card/card.css`;
const image = `${origin}card/card.png`;
const entry = `${origin}card/entry.js`;
const reasons = { missing: "response", corrupt: "integrity", short: "short", overflow: "overflow", cancel: "cancelled" };
type ReadFault = { url: string; fault: keyof typeof reasons };
type Scenario = ReadFault | "decode" | "held entry";
const raster = Buffer.from(await Bun.file("fixtures/card.png.b64").text(), "base64");
const css = Buffer.from(await Bun.file("fixtures/card.css").arrayBuffer());

declare global {
  interface Window {
    activeTypes(): string[];
    mountResult?: string;
    decodingUrl?: string;
  }
}

function observeUrls() {
  const active = new Map<string, string>();
  const create = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = (source) => {
    const url = create(source);
    active.set(url, source instanceof Blob ? source.type : "unexpected");
    return url;
  };
  URL.revokeObjectURL = (url) => {
    revoke(url);
    if (!active.delete(url)) throw Error("unknown URL");
  };
  window.activeTypes = () => [...active.values()];
}

async function serve(route: Route, page: Page, scenario?: ReadFault) {
  const request = route.request();
  const url = request.url();
  if (request.method() !== "GET") return route.abort();
  if (url === origin) return route.fulfill({ contentType: "text/html", body: "<!doctype html><button>Other</button>" });
  if (request.resourceType() !== "fetch") return route.abort();
  if (url === entry) return route.fulfill({ path: "card-identity/entry.js" });
  if (url !== sheet && url !== image) return route.abort();
  const fault = scenario?.url === url ? scenario.fault : undefined;
  if (fault === "missing") return route.fulfill({ status: 404 });
  if (fault === "cancel") {
    await page.evaluate(() => window.resources.withdraw());
    return route.abort();
  }
  let body = Buffer.from(url === sheet ? css : raster);
  if (fault === "corrupt") body[0] = 0;
  if (fault === "short") body = body.subarray(1);
  if (fault === "overflow") body = Buffer.concat([body, Buffer.of(0)]);
  return route.fulfill({ contentType: url === sheet ? "text/css" : "image/png", body });
}

async function check(page: Page, published: number, created: number, live: number) {
  deepStrictEqual(await page.evaluate(() => window.activeTypes()), live ? ["image/png"] : []);
  const trace = await page.evaluate(() => window.resources.trace);
  deepStrictEqual(trace, { published, created, released: created - live, scripts: published ? ["card"] : [], revoked: published ? 1 : 0 });
  for (const selector of ["main", "style", "img", "main button"]) equal(await page.locator(selector).count(), live);
  equal(await page.locator("link, script[src]").count(), 0);
  const other = page.getByRole("button", { name: "Other" });
  await other.click();
  await other.evaluate((button) => button.blur());
  return other.evaluate((button) => getComputedStyle(button).backgroundColor);
}

async function visible(page: Page) {
  const card = page.getByRole("button", { name: "Customer: Ada", exact: true });
  equal(await card.isVisible(), true);
  deepStrictEqual(
    await card.evaluate((button) => {
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.color, style.getPropertyValue("--pylons-action-surface"), style.getPropertyValue("--pylons-action-text")];
    }),
    ["rgb(0, 102, 68)", "rgb(255, 255, 255)", "#006644", "white"],
  );
  const icon = page.locator("main img");
  equal(await icon.isVisible(), true);
  deepStrictEqual(
    await icon.evaluate(async (element) => {
      if (!(element instanceof HTMLImageElement)) throw Error("image");
      await element.decode();
      return [element.src.startsWith("blob:"), element.naturalWidth, element.naturalHeight, element.width, element.height];
    }),
    [true, 2, 2, 24, 24],
  );
  await card.click();
  await page.getByRole("button", { name: "Customer: Ada (3 characters)" }).waitFor();
}

async function lifecycle(page: Page, baseline: string) {
  await page.evaluate(async () => {
    const { mount, withdraw } = window.resources;
    const staged = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const old = mount(() => {
      staged.resolve();
      return resume.promise;
    });
    await staged.promise;
    withdraw();
    await mount();
    resume.resolve();
    await old.then(
      () => {
        throw Error("stale publication");
      },
      (error: unknown) => {
        if (!(error instanceof Error && error.message === "cancelled")) throw error;
      },
    );
  });
  for (const count of [1, 2]) {
    if (count === 2) await page.evaluate(() => window.resources.mount());
    equal(await check(page, count, count + 1, 1), baseline);
    await visible(page);
    await page.evaluate(() => window.resources.withdraw());
    equal(await check(page, count, count + 1, 0), baseline);
  }
}

async function cancelPending(page: Page, scenario: "decode" | "held entry", baseline: string, requests: string[]) {
  const held = Promise.withResolvers<Route>();
  if (scenario === "held entry") await page.route(entry, (route) => held.resolve(route), { times: 1 });
  await page.evaluate((phase) => {
    const { mount, withdraw } = window.resources;
    if (phase === "decode") {
      const native = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = function () {
        window.decodingUrl = this.src;
        const decoding = native.call(this);
        queueMicrotask(withdraw);
        return decoding;
      };
    }
    void mount().then(
      () => {
        window.mountResult = "published";
      },
      (error: unknown) => {
        window.mountResult = error instanceof Error ? error.message : "unexpected";
      },
    );
  }, scenario);
  if (scenario === "held entry") {
    await held.promise;
    await page.evaluate(() => window.resources.withdraw());
  }
  await page.waitForFunction(() => window.mountResult !== undefined);
  equal(await page.evaluate(() => window.mountResult), "cancelled");
  equal(await check(page, 0, 1, 0), baseline);
  if (scenario === "decode") {
    const url = await page.evaluate(() => window.decodingUrl);
    ok(url?.startsWith(`blob:${origin}`));
    // Chromium may report the interrupted local blob load as a request.
    return deepStrictEqual(requests, requests.length === 4 ? [origin, sheet, image, url] : [origin, sheet, image]);
  }
  deepStrictEqual(requests, [origin, sheet, image, entry]);
  await (await held.promise).fulfill({ status: 404 });
  await rejects(
    page.evaluate(() => window.resources.mount()),
    /response/,
  );
  equal(await check(page, 0, 2, 0), baseline);
  deepStrictEqual(requests, [origin, sheet, image, entry, sheet, image]);
}

async function run(browser: Browser, host: string, scenario?: Scenario) {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(4000);
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => requests.push(request.url()));
  await page.route("**/*", (route) => serve(route, page, typeof scenario === "object" ? scenario : undefined));
  try {
    await page.goto(origin);
    await page.evaluate(observeUrls);
    const baseline = await page.locator("button").evaluate((button) => getComputedStyle(button).backgroundColor);
    await page.addScriptTag({ content: host });
    equal(await check(page, 0, 0, 0), baseline);
    deepStrictEqual(requests, [origin]);
    if (typeof scenario === "string") {
      await cancelPending(page, scenario, baseline, requests);
    } else if (scenario) {
      await rejects(
        page.evaluate(() => window.resources.mount()),
        new RegExp(reasons[scenario.fault]),
      );
      equal(await check(page, 0, 0, 0), baseline);
      deepStrictEqual(requests, scenario.url === sheet ? [origin, sheet] : [origin, sheet, image]);
    } else {
      await lifecycle(page, baseline);
      deepStrictEqual(requests, [origin, sheet, image, sheet, image, entry, sheet, image]);
    }
    deepStrictEqual(errors, []);
    console.log(scenario ?? "stale demand + two mounts", requests.length, "requests");
  } finally {
    await page.close();
  }
}

await identityBuild();
const build = await Bun.build({
  entrypoints: ["resources-host.ts"],
  target: "browser",
  format: "iife",
  define: { "process.env.NODE_ENV": '"production"', CARD_DIGEST: JSON.stringify(pins.card) },
});
const [output] = build.outputs;
ok(build.success && output && build.outputs.length === 1);
const host = await output.text();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium" });
try {
  console.log("Chromium", browser.version());
  await run(browser, host);
  await run(browser, host, "decode");
  await run(browser, host, "held entry");
  for (const url of [sheet, image]) {
    for (const fault of ["missing", "corrupt", "short", "overflow", "cancel"] as const) await run(browser, host, { url, fault });
  }
} finally {
  await browser.close();
}
