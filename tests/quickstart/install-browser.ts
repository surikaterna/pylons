import assert from "node:assert/strict";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { serveEditor } from "../../examples/host-plugin-quickstart/serve.js";

const editorSha256 = "3d993ab3ffe4fbbbc1ce6b3e105aedca12747e43bd884974d50bb3db7f8f2780";
const slug = { label: "Generate URL slug", file: "slugify-title.js", global: "example_slugify_title", output: "hello-world" };
const titleCase = { label: "Convert to title case", file: "title-case.js", global: "example_title_case", output: "Hello World" };
const input = "hello WORLD";

async function checkEditor(origin: string) {
  const response = await fetch(new URL("editor.js", origin));
  assert.equal(response.status, 200);
  const bytes = await response.arrayBuffer();
  assert.equal(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"), editorSha256);
}

function globals(page: Page) {
  return page.evaluate((names) => names.filter((name) => Reflect.has(globalThis, name)), [slug.global, titleCase.global]);
}

async function discover(page: Page, origin: string, actions: readonly (typeof slug)[]) {
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  await page.getByText("Title action discovery complete.", { exact: true }).waitFor();
  const title = page.getByRole("textbox", { name: "Document title" });
  await title.fill(input);
  await page.getByText("Title actions", { exact: true }).press("Enter");
  assert.deepEqual((await page.locator("#actions").getByRole("button").allTextContents()).sort(), actions.map(({ label }) => label).sort());
  const cold = [origin, new URL("editor.js", origin).href, new URL("catalog.json", origin).href];
  const loads = () => page.locator("#diagnostics").getAttribute("data-load-attempts");
  const result = page.locator("#action-result");
  assert.deepEqual(requests, cold);
  assert.deepEqual(await globals(page), []);
  assert.equal(await loads(), "0");
  return { requests, errors, cold, loads, result, title };
}

async function exerciseOrder(page: Page, origin: string, order: readonly (typeof slug)[]) {
  const { requests, errors, cold, loads, result, title } = await discover(page, origin, order);
  const role = page.getByLabel("Local example role");
  await role.selectOption("local-reader");
  for (const [index, action] of order.entries()) {
    await page.getByRole("button", { name: action.label }).press("Enter");
    // Both actions use the same denial text; wait for a fresh dispatch.
    await page
      .locator("#diagnostics")
      .getByText(/^authorization · denied/)
      .nth(index)
      .waitFor({ state: "attached" });
    await result.getByText(/Action denied/).waitFor();
  }
  assert.deepEqual(requests, cold);
  assert.deepEqual(await globals(page), []);
  assert.equal(await loads(), "0");
  await role.selectOption("local-editor");
  for (const [index, action] of order.entries()) {
    const button = page.getByRole("button", { name: action.label, exact: true });
    assert.equal(await button.isEnabled(), true);
    await button.press("Enter");
    await result.getByText(action.output, { exact: true }).waitFor();
    assert.equal(await title.inputValue(), input);
    assert.equal(await loads(), String(index + 1));
    const selected = order.slice(0, index + 1);
    assert.deepEqual((await globals(page)).sort(), selected.map((entry) => entry.global).sort());
    const execution = requests.slice(cold.length);
    assert.equal(execution.length, selected.length * 2);
    for (const [slot, entry] of selected.entries()) {
      assert.equal(execution[2 * slot], new URL(`artifacts/${entry.file}`, origin).href);
      assert.ok(execution[2 * slot + 1]?.startsWith(`blob:${origin}`));
    }
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ editorSha256, cold, deniedExecutionRequests: 0, order, requests, evaluated: await globals(page) }));
}

async function compareInstall(browser: Browser, install: string, orders: readonly (readonly (typeof slug)[])[], titleCaseApproved: boolean) {
  const { server } = await serveEditor(0, install);
  try {
    const origin = server.url.href;
    await checkEditor(origin);
    if (!titleCaseApproved) assert.equal((await fetch(new URL(`artifacts/${titleCase.file}`, origin))).status, 404);
    for (const order of orders) {
      const context = await browser.newContext();
      try {
        await exerciseOrder(await context.newPage(), origin, order);
      } finally {
        await context.close();
      }
    }
  } finally {
    await server.stop(true);
  }
}

const [install, update] = process.argv.slice(2);
if (!install || !update) throw new Error("Usage: bun install-browser.ts <slug-only install> <staged update>");
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
try {
  console.log(`Installation comparison in Chromium ${browser.version()}`);
  console.log("Before: only slug installed");
  await compareInstall(browser, install, [[slug]], false);
  await copyFile(join(update, "title-case.package.json"), join(install, "declarations/title-case.package.json"));
  await copyFile(join(update, "title-case.js"), join(install, "artifacts/title-case.js"));
  await copyFile(join(update, "installed.json"), join(install, "installed.json"));
  console.log("Staged: title case installed without approval");
  await compareInstall(browser, install, [[slug]], false);
  await copyFile(join(update, "operator.json"), join(install, "operator.json"));
  console.log("After: both releases approved");
  await compareInstall(
    browser,
    install,
    [
      [slug, titleCase],
      [titleCase, slug],
    ],
    true,
  );
} finally {
  await browser.close();
}
