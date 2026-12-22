import { deepStrictEqual, equal } from "node:assert/strict";
import { type Browser, chromium, type Page } from "playwright-core";
import { pin } from "../artifacts/operator.ts";
import type { Mode } from "./client.ts";
import { bundle, fixture } from "./fixture.ts";

const ids = ["host", "plugin", "plain", "view"];
const integrity = `sha256-${Buffer.from(pin.digest, "hex").toString("base64")}`;
const idle = { lifecycle: [], diagnostics: [], scripts: [], evaluated: false, remaining: 0 };
const active = { ...idle, lifecycle: ["loaded", "activated"], evaluated: true, scripts: [integrity] };
const cleaned = { ...active, lifecycle: [...active.lifecycle, "cleaned"] };
const field = (page: Page, id: string) => page.getByRole("textbox", { name: `Order ${id}`, exact: true });

async function value(page: Page, id: string, expected: string) {
  await page.waitForFunction(
    ([label, text]) => Array.from(document.querySelectorAll("input")).some((input) => input.labels?.[0]?.textContent === label && input.value === text),
    [`Order ${id}`, expected],
  );
  equal(await field(page, id).inputValue(), expected);
}

async function exercise(page: Page) {
  for (const id of ids) {
    const input = field(page, id);
    await input.focus();
    await page.keyboard.press("a");
    await value(page, id, "a");
  }
  await page.evaluate(() => remote.update());
  await value(page, "plain", "new");
  const plain = field(page, "plain");
  await plain.press("End");
  await page.keyboard.press("x");
  await value(page, "plain", "newx");
  deepStrictEqual(await page.evaluate(() => remote.edits), [...ids.map((id) => `${id}:initial:a`), "plain:latest:newx"]);
}

async function authorized(page: Page, server: ReturnType<typeof fixture>) {
  await page.evaluate((names) => names.forEach(remote.mount), ids);
  await page.waitForFunction(() => remote.attempts.length === 4);
  deepStrictEqual(await page.evaluate(() => [...remote.attempts].sort()), [...ids].sort());
  deepStrictEqual(await page.evaluate(() => remote.published), []);
  server.release();
  await page.waitForFunction(() => document.querySelectorAll("input").length === 4);
  deepStrictEqual(await page.evaluate(() => remote.status()), active);
  const cold = await server.check(true);
  await exercise(page);
  await page.evaluate(() => remote.mount("repeat"));
  await field(page, "repeat").waitFor();
  equal(await page.getByRole("textbox").count(), 5);
  const expected = [...ids, "repeat"].sort();
  deepStrictEqual(await page.evaluate(() => [...remote.published].sort()), expected);
  deepStrictEqual(await page.evaluate(() => remote.withdrawn), []);
  const repeat = await server.check(true);
  equal(repeat, cold);
  console.log("HTTP body bytes", { cold, repeat, repeatIncrement: repeat - cold });
  equal(await page.evaluate(() => remote.withdraw()), true);
  await page.waitForFunction(() => !document.querySelector("input"));
  deepStrictEqual(await page.evaluate(() => [...remote.withdrawn].sort()), expected);
  equal(await page.locator("[role=alert]").count(), 0);
  deepStrictEqual(await page.evaluate(() => remote.status()), cleaned);
}

async function rejected(page: Page, mode: Exclude<Mode, "authorized" | "discovery">) {
  await page.evaluate(() => remote.mount("host"));
  if (mode === "race") {
    await page.waitForFunction(() => remote.pending());
    deepStrictEqual(await page.evaluate(() => remote.status()), active);
    equal(await page.evaluate(() => remote.withdraw()), true);
    await page.evaluate(() => remote.resume());
  }
  await page.getByRole("alert").waitFor();
  equal(await page.locator("input").count(), 0);
  deepStrictEqual(await page.evaluate(() => [remote.attempts, remote.published, remote.withdrawn, remote.edits]), [["host"], [], [], []]);
  const expected = {
    denied: { ...idle, diagnostics: ["admission-denied"] },
    missing: { ...idle, lifecycle: ["denied"], diagnostics: ["load-failed"] },
    corrupt: { ...idle, lifecycle: ["integrity-mismatch"], diagnostics: ["load-failed", "load-failed"] },
    race: cleaned,
  };
  deepStrictEqual(await page.evaluate(() => remote.status()), expected[mode]);
}

async function realm(browser: Browser, host: Buffer, mode: Mode) {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  const server = fixture(page, host, mode === "corrupt");
  try {
    await page.goto(server.origin);
    await page.evaluate(async (scenario) => {
      globalThis.remote = await openRemote(scenario);
    }, mode);
    deepStrictEqual(await page.evaluate(() => remote.metadata), ["orders"]);
    deepStrictEqual(await page.evaluate(() => remote.status()), idle);
    const initial = await server.check(false);
    if (mode === "discovery") console.log("HTTP body bytes", { initial, host: host.length, html: initial - host.length });
    if (mode === "authorized") await authorized(page, server);
    else if (mode !== "discovery") {
      server.release();
      await rejected(page, mode);
    }
    const before = await page.evaluate(() => remote.status());
    equal(await page.evaluate(() => remote.close()), true);
    deepStrictEqual(await page.evaluate(() => remote.status()), before);
    const transferred = mode === "authorized" || mode === "corrupt" || mode === "race";
    await server.check(transferred);
    console.log(mode, transferred ? pin.bytes : 0, "HTTP remote bytes", before.lifecycle, await page.evaluate(() => [remote.published, remote.withdrawn]));
  } finally {
    server.release();
    await page.close();
    await server.stop();
  }
}

const { bytes: host } = await bundle();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
try {
  console.log("Chromium", browser.version());
  for (const mode of ["discovery", "authorized", "race", "denied", "missing", "corrupt"] as const) await realm(browser, host, mode);
} finally {
  await browser.close();
}
