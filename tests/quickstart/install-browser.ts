import assert from "node:assert/strict";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { fields, rows } from "../../examples/host-plugin-quickstart/catalog-fields.js";
import { serveEditor } from "../../examples/host-plugin-quickstart/serve.js";
import { verifyBundle } from "./bundle-inputs.js";

// Packed Core local-frame candidate, not an expectation derived from this run. See docs/validation.md.
const editorSha256 = "d4a6ba5840cac24256f0e9d4a2e8b64cc3cd107226e6855ad96268907ffd49da";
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

async function compareInstall(browser: Browser, install: string, orders: readonly (readonly (typeof slug)[])[], unapproved?: typeof slug) {
  const { server, inputs } = await serveEditor(0, install);
  try {
    const origin = server.url.href;
    await checkEditor(origin);
    console.log(JSON.stringify({ normalEditorInputs: await verifyBundle(inputs) }));
    for (const path of ["dev/editor.js", "dev/realm.js", "dev/realm", "dev/config", "@vite/client"]) {
      assert.equal((await fetch(new URL(path, origin))).status, 404, `Dev route should be disabled: ${path}`);
    }
    if (unapproved) assert.equal((await fetch(new URL(`artifacts/${unapproved.file}`, origin))).status, 404);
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

const bothOrders = [
  [slug, titleCase],
  [titleCase, slug],
];

async function slugFirst(browser: Browser, install: string, update: string) {
  console.log("Before: only slug installed");
  await compareInstall(browser, install, [[slug]], titleCase);
  await copyFile(join(update, "title-case.package.json"), join(install, "declarations/title-case.package.json"));
  await copyFile(join(update, "title-case.js"), join(install, "artifacts/title-case.js"));
  await copyFile(join(update, "installed.json"), join(install, "installed.json"));
  console.log("Staged: title case installed without approval");
  await compareInstall(browser, install, [[slug]], titleCase);
  await copyFile(join(update, "operator.json"), join(install, "operator.json"));
  console.log("After: both releases approved");
  await compareInstall(browser, install, bothOrders);
}

async function titleCaseFirst(browser: Browser, install: string, update: string, slugStage: string) {
  const approved: unknown = await Bun.file(join(update, "operator.json")).json();
  const operator = fields(approved, ["schemaVersion", "trustedPublisherIds", "approvals"]);
  const approvals = rows(operator.approvals, "approvals").filter((entry) => {
    const { definition } = fields(entry, ["definition", "definitionSha256", "releases"]);
    return fields(definition, ["pluginId", "definitionVersion"]).pluginId !== "@pylons-demo/slugify-title";
  });
  const manifest = (declarations: string[]) => Bun.write(join(install, "installed.json"), JSON.stringify({ schemaVersion: 1, declarations }));
  const titleCaseDeclaration = "title-case.package.json";
  const initial = ["title-tools.package.json", titleCaseDeclaration];
  await mkdir(join(install, "artifacts"), { recursive: true });
  await mkdir(join(install, "declarations"));
  await copyFile(join(slugStage, "declarations/title-tools.package.json"), join(install, "declarations/title-tools.package.json"));
  await copyFile(join(update, titleCase.file), join(install, "artifacts", titleCase.file));
  await copyFile(join(update, titleCaseDeclaration), join(install, "declarations", titleCaseDeclaration));
  await manifest(initial);
  await Bun.write(join(install, "operator.json"), JSON.stringify({ ...operator, approvals }));
  console.log("Before: only title case installed");
  await compareInstall(browser, install, [[titleCase]], slug);
  await copyFile(join(slugStage, "artifacts", slug.file), join(install, "artifacts", slug.file));
  await copyFile(join(slugStage, "declarations/slugify-title.package.json"), join(install, "declarations/slugify-title.package.json"));
  await manifest([...initial, "slugify-title.package.json"]);
  console.log("Staged: slug installed without approval");
  await compareInstall(browser, install, [[titleCase]], slug);
  await copyFile(join(update, "operator.json"), join(install, "operator.json"));
  console.log("After: both releases approved in reverse install order");
  await compareInstall(browser, install, bothOrders);
}

const [install, update, reverse] = process.argv.slice(2);
if (!install || !update || !reverse) throw new Error("Usage: bun install-browser.ts <slug-first> <staged update> <title-case-first>");
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
try {
  console.log(`Installation comparison in Chromium ${browser.version()}`);
  await slugFirst(browser, install, update);
  await titleCaseFirst(browser, reverse, update, install);
} finally {
  await browser.close();
}
