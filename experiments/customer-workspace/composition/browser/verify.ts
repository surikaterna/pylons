import { deepStrictEqual, equal } from "node:assert/strict";
import { chromium, type Page } from "playwright-core";
import type {} from "./client.tsx";

const field = (page: Page, id: string) => page.getByRole("textbox", { name: `Order ${id}`, exact: true });

async function value(page: Page, id: string, expected: string) {
  await page.waitForFunction(
    ([label, text]) => Array.from(document.querySelectorAll("input")).some((input) => input.labels?.[0]?.textContent === label && input.value === text),
    [`Order ${id}`, expected],
  );
  equal(await field(page, id).inputValue(), expected);
}

async function edit(page: Page, id: string, key: string, expected: string) {
  const input = field(page, id);
  await input.focus();
  await input.press("End");
  await page.keyboard.press(key);
  await value(page, id, expected);
}

async function middleEdits(page: Page) {
  for (const id of ["host", "plugin", "plain", "view"]) {
    const input = field(page, id);
    await input.focus();
    await page.keyboard.type("abcd");
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("x");
    await value(page, id, "axbcd");
    deepStrictEqual(await input.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd]), [2, 2]);
    await page.keyboard.press("y");
    await value(page, id, "axybcd");
    deepStrictEqual(await input.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd]), [3, 3]);
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.type("pq");
    await value(page, id, "axpqbcd");
    deepStrictEqual(await input.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd]), [4, 4]);
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Backspace");
    await value(page, id, "");
    const expected = ["a", "ab", "abc", "abcd", "axbcd", "axybcd", "axpbcd", "axpqbcd", ""].map((text) => `${id}:initial:${text}`);
    deepStrictEqual(await page.evaluate(() => editors.edits.splice(0)), expected);
  }
}

async function exercise(page: Page) {
  for (const id of ["host", "plugin", "plain", "view"]) await value(page, id, "");
  equal(await page.getByRole("textbox").count(), 4);
  await middleEdits(page);
  await edit(page, "host", "a", "a");
  await edit(page, "plugin", "b", "b");
  await edit(page, "plain", "c", "c");
  await edit(page, "view", "d", "d");
  await page.evaluate(() => editors.plain.update("new"));
  await value(page, "plain", "new");
  await page.evaluate(() => editors.replayInitial());
  await edit(page, "plain", "x", "newx");
  await page.evaluate(() => {
    editors.plain.dispose();
    editors.plain.dispose();
    editors.stale("plain");
    editors.plugin.cancel();
    editors.stale("plugin");
  });
  for (const id of ["plain", "plugin"]) await field(page, id).waitFor({ state: "detached" });
  await edit(page, "host", "z", "az");
  equal(await field(page, "view").inputValue(), "d");
  deepStrictEqual(await page.evaluate(() => editors.counts()), [1, 1, 4, 4, 2, 0, 0]);
  deepStrictEqual(await page.evaluate(() => editors.edits), [
    "host:initial:a",
    "plugin:initial:b",
    "plain:initial:c",
    "view:initial:d",
    "plain:latest:newx",
    "host:initial:az",
  ]);
}

async function invalidate(page: Page, retire: boolean) {
  const before = await page.evaluate(() => editors.edits);
  await page.evaluate(() => editors.view.update("pending"));
  await page.waitForFunction(() => editors.waiting());
  equal(await field(page, "view").inputValue(), "d");
  await page.evaluate(async (revoke) => {
    if (revoke) {
      if (!(await editors.retire())) throw Error("Retirement failed");
    } else editors.withdraw();
    editors.stale();
  }, retire);
  await page.waitForFunction(() => !document.querySelector("input"));
  await page.evaluate(async () => {
    editors.release();
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    editors.stale();
  });
  equal(await page.locator("input,[role=alert]").count(), 0);
  deepStrictEqual(await page.evaluate(() => editors.edits), before);
  deepStrictEqual(await page.evaluate(() => editors.counts()), [1, 1, 4, 4, 4, Number(retire), 0]);
}

async function recover(page: Page) {
  await page.evaluate(async () => {
    globalThis.freshEditor = await editors.remount();
  });
  await edit(page, "fresh", "r", "r");
  await page.evaluate(() => freshEditor.dispose());
  equal(await page.evaluate(() => editors.edits.at(-1)), "fresh:initial:r");
}

async function sharedCancellation(page: Page) {
  for (const id of ["host", "plugin", "plain", "view"]) await value(page, id, "");
  await page.evaluate(() => editors.host.cancel());
  for (const id of ["host", "plugin"]) await field(page, id).waitFor({ state: "detached" });
  deepStrictEqual(await page.evaluate(() => editors.counts()), [1, 1, 4, 4, 2, 0, 0]);
  await edit(page, "plain", "x", "x");
  deepStrictEqual(await page.evaluate(() => editors.edits), ["plain:initial:x"]);
}

async function scenario(page: Page, shared: boolean, retire: boolean) {
  await page.evaluate(async (useShared) => {
    globalThis.editors = await globalThis.openEditors(useShared);
  }, shared);
  if (shared) return sharedCancellation(page);
  await exercise(page);
  await invalidate(page, retire);
  if (retire) await recover(page);
}

const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
try {
  for (const mode of ["provider withdrawal", "retirement and remount", "shared cancellation"]) {
    const retire = mode === "retirement and remount";
    const page = await browser.newPage({ serviceWorkers: "block" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.setDefaultTimeout(5000);
    await page.route("**/*", (route) => route.abort());
    await page.addScriptTag({ path: "client.js", type: "module" });
    await scenario(page, mode === "shared cancellation", retire);
    equal(await page.evaluate(() => editors.close()), true);
    deepStrictEqual(await page.evaluate(() => editors.counts()), retire ? [2, 2, 5, 5, 5, 2, 0] : [1, 1, 4, 4, 4, 1, 0]);
    await page.close();
    deepStrictEqual(errors, []);
    console.log("Chromium", browser.version(), mode, "passed");
  }
} finally {
  await browser.close();
}
