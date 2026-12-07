import assert from "node:assert/strict";
import { chromium, type Page } from "playwright-core";
import { grantLifetime } from "../../examples/host-plugin-quickstart/grant.js";
import { serveEditor } from "../../examples/host-plugin-quickstart/serve.js";
import { verifyBundle } from "./bundle-inputs.js";

const catalog = "/catalog.json";
const slugPath = "/artifacts/slugify-title.js";
const siblingPath = "/artifacts/title-case.js";
const title = "hello WORLD";
const slug = (page: Page) => page.getByRole("button", { name: "Generate URL slug" });
const sibling = (page: Page) => page.getByRole("button", { name: "Convert to title case" });
const refresh = (page: Page) => page.getByRole("button", { name: "Refresh title actions" });
const result = (page: Page) => page.locator("#action-result");
const status = (page: Page) => page.locator("#discovery");

async function open(page: Page, origin: string, admit = true) {
  const paths: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => paths.push(request.url().startsWith("blob:") ? "blob" : new URL(request.url()).pathname));
  const read = page.waitForResponse((response) => new URL(response.url()).pathname === catalog);
  await page.goto(origin);
  const response = await read;
  assert.equal(response.headers()["cache-control"], "no-store");
  await status(page)
    .getByText(admit ? "Title action discovery complete." : /^Could not refresh/)
    .waitFor();
  await page.getByLabel("Document title").fill(title);
  await page.getByText("Title actions", { exact: true }).press("Enter");
  assert.deepEqual(paths, ["/", "/editor.js", catalog]);
  return { paths, errors };
}

async function warmOffline(page: Page, origin: string) {
  const { paths, errors } = await open(page, origin);
  await slug(page).press("Enter");
  await result(page).getByText("hello-world", { exact: true }).waitFor();
  const original = await slug(page).elementHandle();
  const start = performance.now();
  await page.context().setOffline(true);
  await Bun.sleep(grantLifetime + 5_000);
  const elapsed = Math.round(performance.now() - start);
  assert.ok(elapsed > grantLifetime);
  await page.getByLabel("Document title").fill("Still Offline");
  await slug(page).press("Enter");
  await result(page).getByText("still-offline", { exact: true }).waitFor();
  assert.deepEqual(paths, ["/", "/editor.js", catalog, slugPath, "blob"]);
  const failed = page.waitForEvent("requestfailed", (request) => new URL(request.url()).pathname === catalog);
  await refresh(page).click();
  await failed;
  await status(page)
    .getByText(/^Could not refresh/)
    .waitFor();
  assert.equal(await original.evaluate((node) => node.isConnected), true);
  assert.equal(await sibling(page).count(), 1);
  await page.getByLabel("Document title").fill("After Refresh");
  await slug(page).press("Enter");
  await result(page).getByText("after-refresh", { exact: true }).waitFor();
  assert.equal(await original.evaluate((node) => node === document.activeElement), true);
  assert.deepEqual(paths, ["/", "/editor.js", catalog, slugPath, "blob", catalog]);
  assert.equal(await page.locator("#diagnostics").getAttribute("data-load-attempts"), "1");
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ case: "warm offline after former expiry and failed explicit refresh", elapsed, paths }));
}

async function coldOffline(page: Page, origin: string) {
  const { paths, errors } = await open(page, origin);
  assert.equal(await sibling(page).count(), 1);
  await page.context().setOffline(true);
  const role = page.getByLabel("Local example role");
  await role.selectOption("local-reader");
  await sibling(page).press("Enter");
  await result(page)
    .getByText(/^Action denied/)
    .waitFor();
  assert.deepEqual(paths, ["/", "/editor.js", catalog]);
  await role.selectOption("local-editor");
  await sibling(page).press("Enter");
  await result(page)
    .getByText(/^Action failed \(demand:/)
    .waitFor();
  assert.equal(await page.evaluate(() => Reflect.has(globalThis, "example_title_case")), false);
  assert.deepEqual(paths, ["/", "/editor.js", catalog, siblingPath]);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ case: "approved but unfetched cold offline", paths }));
}

async function noPlan(page: Page, origin: string) {
  for (const expiresAt of [undefined, Date.now() - 1]) {
    await page.route(`**${catalog}`, async (route) => {
      const response = await route.fetch();
      const current: unknown = await response.json();
      assert.ok(current && typeof current === "object");
      await route.fulfill({ headers: { "cache-control": response.headers()["cache-control"] ?? "" }, json: { ...current, expiresAt } });
    });
    const { paths } = await open(page, origin, false);
    assert.equal(await page.locator("#actions button").count(), 0);
    await page.unrouteAll({ behavior: "wait" });
    await refresh(page).click();
    await slug(page).waitFor();
    assert.deepEqual(paths, ["/", "/editor.js", catalog, catalog]);
    console.log(JSON.stringify({ case: expiresAt === undefined ? "missing metadata grant" : "expired metadata grant", paths }));
    page.removeAllListeners("request");
  }
}

async function backForward(page: Page, origin: string) {
  await page.addInitScript(() =>
    window.addEventListener("pageshow", ({ persisted }) => {
      document.documentElement.dataset.restored = String(persisted);
    }),
  );
  const { paths } = await open(page, origin);
  await slug(page).press("Enter");
  await result(page).getByText("hello-world", { exact: true }).waitFor();
  await page.goto(new URL("/no-such-page", origin).href);
  await page.goBack({ waitUntil: "commit" });
  await page.waitForFunction(() => document.documentElement.dataset.restored === "true");
  assert.equal(await page.getByLabel("Document title").inputValue(), title);
  assert.ok(await slug(page).evaluate((node) => node === document.activeElement));
  const before = paths.length;
  await page.getByLabel("Document title").fill("Already Warm");
  await slug(page).press("Enter");
  await result(page).getByText("already-warm", { exact: true }).waitFor();
  assert.deepEqual(paths.slice(before), []);
  console.log(JSON.stringify({ case: "BFCache restores a warm session with no reads", paths }));
}

const install = process.argv[2];
if (!install) throw new Error("Expected private packed install directory");
const { server, inputs } = await serveEditor(0, install);
try {
  console.log(JSON.stringify({ ordinaryInputs: await verifyBundle(inputs) }));
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"], ignoreDefaultArgs: ["--disable-back-forward-cache"] });
  try {
    const origin = server.url.href;
    const cases = [warmOffline, coldOffline, noPlan, backForward].map(async (probe) => probe(await browser.newPage(), origin));
    const outcomes = await Promise.allSettled(cases);
    for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
  } finally {
    await browser.close();
  }
} finally {
  await server.stop(true);
}
