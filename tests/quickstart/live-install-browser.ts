import assert from "node:assert/strict";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { serveEditor } from "../../examples/host-plugin-quickstart/serve.js";

const slug = (page: Page) => page.getByRole("button", { name: "Generate URL slug" });
const sibling = (page: Page) => page.getByRole("button", { name: "Convert to title case" });
const refresh = (page: Page) => page.getByRole("button", { name: "Refresh title actions" });
const result = (page: Page) => page.locator("#action-result");

async function repeatedStaging(page: Page, origin: string) {
  const paths: string[] = [];
  page.on("request", (request) => paths.push(request.url().startsWith("blob:") ? "blob" : new URL(request.url()).pathname));
  await page.goto(origin);
  await page.getByText("Title actions", { exact: true }).press("Enter");
  await page.getByText("Action diagnostics", { exact: true }).click();
  const unapproved = page.getByText("unapproved · @pylons-demo/title-case", { exact: true });
  await unapproved.waitFor();
  const diagnostics = page.locator("#diagnostics");
  const initial = await diagnostics.locator("li").allTextContents();
  for (let cycle = 0; cycle < 30; cycle++) {
    await page.getByRole("button", { name: "Revoke title action access" }).click();
    assert.equal(await slug(page).count(), 0);
    await refresh(page).press("Enter");
    await slug(page).waitFor();
    assert.equal(await sibling(page).count(), 0);
    assert.equal(await unapproved.count(), 1);
  }
  assert.deepEqual(await diagnostics.locator("li").allTextContents(), initial);
  assert.equal(await diagnostics.getAttribute("data-load-attempts"), "0");
  assert.equal(await result(page).textContent(), "");
  assert.deepEqual(paths, ["/", "/editor.js", ...Array.from({ length: 31 }, () => "/catalog.json")]);
  await page.close();
  console.log(JSON.stringify({ case: "30 staged-sibling revoke/refresh cycles, cold and bounded", findings: initial, catalogReads: 31, loadAttempts: 0 }));
}

async function exercise(page: Page, observer: Page, origin: string, install: string, update: string) {
  const paths: string[] = [];
  page.on("request", (request) => paths.push(request.url().startsWith("blob:") ? "blob" : new URL(request.url()).pathname));
  await page.goto(origin);
  await page.getByText("Title actions", { exact: true }).press("Enter");
  await page.getByLabel("Document title").fill("hello WORLD");
  await slug(page).press("Enter");
  await result(page).getByText("hello-world", { exact: true }).waitFor();
  const existing = await slug(page).elementHandle();
  await copyFile(join(update, "title-case.package.json"), join(install, "declarations/title-case.package.json"));
  await copyFile(join(update, "title-case.js"), join(install, "artifacts/title-case.js"));
  await copyFile(join(update, "installed.json"), join(install, "installed.json"));
  await refresh(page).dispatchEvent("click");
  await page.locator("#diagnostics").getByText("unapproved · @pylons-demo/title-case", { exact: true }).waitFor({ state: "attached" });
  assert.equal(await sibling(page).count(), 0);
  assert.equal((await fetch(new URL("/artifacts/title-case.js", origin))).status, 404);
  await repeatedStaging(observer, origin);
  await copyFile(join(update, "operator.json"), join(install, "operator.json"));
  await refresh(page).dispatchEvent("click");
  await sibling(page).waitFor();
  assert.ok(await existing.evaluate((node) => node === document.activeElement));
  await page.getByLabel("Document title").fill("fresh TITLE");
  await slug(page).press("Enter");
  await result(page).getByText("fresh-title", { exact: true }).waitFor();
  assert.deepEqual(paths, ["/", "/editor.js", "/catalog.json", "/artifacts/slugify-title.js", "blob", "/catalog.json", "/catalog.json"]);
  await sibling(page).press("Enter");
  await result(page).getByText("Fresh Title", { exact: true }).waitFor();
  assert.deepEqual(paths.slice(7), ["/artifacts/title-case.js", "blob"]);
  assert.equal(await page.locator("#diagnostics").getAttribute("data-load-attempts"), "2");
  console.log(JSON.stringify({ case: "live stage and approve; warm sibling retained; fresh title-case demand", paths }));
}

const [install, update] = process.argv.slice(2);
if (!install || !update) throw new Error("Expected private packed install and update directories");
const { server } = await serveEditor(0, install);
try {
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    await exercise(await browser.newPage(), await browser.newPage(), server.url.href, install, update);
  } finally {
    await browser.close();
  }
} finally {
  await server.stop(true);
}
