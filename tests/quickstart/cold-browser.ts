import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { chromium, type Page } from "playwright-core";
import { mfRelease } from "../../examples/host-plugin-quickstart/mf-release.js";
import { serveEditor } from "../../examples/host-plugin-quickstart/serve.js";

const canary = "globalThis.__titleArtifactEvaluated = true;";

function evaluated(page: Page, marker = mfRelease.container) {
  return page.evaluate((name) => Reflect.has(globalThis, name), marker);
}

function trace(page: Page) {
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("pageerror", (error) => errors.push(error.message));
  return { requests, errors };
}

async function exerciseEditor(page: Page, origin: string) {
  await page.goto(origin);
  await page.locator("#discovery").getByText("Title action discovery complete.").waitFor();
  const title = page.getByRole("textbox", { name: "Document title" });
  await title.focus();
  await title.fill("My First Post");
  await page.keyboard.press("Tab");
  const menu = page.getByText("Title actions", { exact: true });
  assert.equal(await menu.evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press("Enter");
  const action = page.getByRole("button", { name: "Generate URL slug" });
  await action.waitFor();
  assert.equal(await action.isEnabled(), true);
  assert.equal(await title.inputValue(), "My First Post");
  assert.equal(await page.locator("#diagnostics").getAttribute("data-load-attempts"), "0");
  return { action, title, role: page.getByLabel("Local example role"), result: page.locator("#action-result") };
}

async function verifyTitleAction(page: Page, origin: string) {
  const { requests, errors } = trace(page);
  const artifact = new URL(mfRelease.artifactPath, origin).href;
  const { action, title, role, result } = await exerciseEditor(page, origin);
  const cold = [origin, new URL("editor.js", origin).href];
  assert.deepEqual(requests, cold);
  assert.equal(await evaluated(page), false);

  await role.selectOption("local-reader");
  await action.click();
  await result.getByText(/Action denied/).waitFor();
  assert.deepEqual(requests, cold);
  assert.equal(await evaluated(page), false);
  assert.equal(await page.locator("#diagnostics").getAttribute("data-load-attempts"), "0");

  await role.selectOption("local-editor");
  await title.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.equal(await action.evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press("Enter");
  await result.getByText("my-first-post", { exact: true }).waitFor();
  assert.equal(await evaluated(page), true);
  assert.equal(await title.inputValue(), "My First Post");

  await title.fill("!!!");
  await action.click();
  await result.getByText(/invoke: invalid-input/).waitFor();
  await role.selectOption("local-reader");
  await action.click();
  await result.getByText(/Action denied/).waitFor();
  assert.deepEqual(requests.slice(0, 3), [...cold, artifact]);
  assert.equal(requests.length, 4);
  assert.ok(requests[3]?.startsWith(`blob:${origin}`));
  assert.deepEqual(errors, []);
  await page.getByText("Action diagnostics", { exact: true }).click();
  const lines = await page.locator("#diagnostics li").allTextContents();
  assert.ok(lines.includes(`Load · @pylons-demo/slugify-title@2.0.0 · provider/factory · ${artifact} · sha256:${mfRelease.digest}`));
  assert.ok(lines.includes("Invoke · success · @pylons-demo/slugify-title@2.0.0 · generate-url-slug · slugify-title.generate@2"));
  assert.equal(await page.locator("#diagnostics").getAttribute("data-load-attempts"), "1");
  console.log(JSON.stringify({ cold, requests, coldLoaderCalls: 0, deniedLoaderCalls: 0, totalLoaderCalls: 1, output: "my-first-post", lines }));
}

async function verifyIntegrity(page: Page, origin: string) {
  const artifact = new URL(mfRelease.artifactPath, origin).href;
  const { requests, errors } = trace(page);
  await page.route(artifact, (route) => route.fulfill({ contentType: "application/javascript", body: canary }));
  const { action, result } = await exerciseEditor(page, origin);
  await action.click();
  await result.getByText(/Action failed \(demand:/).waitFor();
  await page.getByText("Action diagnostics", { exact: true }).click();
  await page
    .locator("#diagnostics")
    .getByText(/Load · integrity-mismatch/)
    .waitFor();
  assert.equal(await evaluated(page, "__titleArtifactEvaluated"), false);
  assert.equal(await evaluated(page), false);
  assert.deepEqual(requests, [origin, new URL("editor.js", origin).href, artifact]);
  assert.deepEqual(errors, []);
  // Deliberately bypass Pylons only here to prove the request/evaluation witness.
  await page.addScriptTag({ url: artifact });
  assert.equal(requests.filter((request) => request === artifact).length, 2);
  assert.equal(await evaluated(page, "__titleArtifactEvaluated"), true);
  console.log(JSON.stringify({ integrityMismatch: true, substitutedBytesEvaluated: false, canaryPositiveControl: true }));
}

async function verifyBundle(inputs: readonly string[]) {
  const root = await realpath(process.cwd());
  const sources = await Promise.all(inputs.map((path) => realpath(resolve(root, path))));
  assert.ok(sources.every((path) => path.startsWith(`${root}${sep}`) && !/\/(?:author|vite|devhost)\//.test(path)));
  const entries = ["contracts/dist/index.js", "core/dist/index.js", "loader-mf/dist/browser.js"];
  for (const entry of entries) {
    assert.ok(sources.includes(resolve(root, "node_modules/@pylons", entry)), `Bundle did not use installed ${entry}`);
  }
  console.log(JSON.stringify({ bundledFromPackedConsumer: entries, inputCount: sources.length }));
}

const artifact = process.argv[2];
if (!artifact) throw new Error("Usage: bun tests/quickstart/cold-browser.ts /absolute/path/to/slugify-title.js");
const { server, inputs } = await serveEditor(0, artifact);
try {
  await verifyBundle(inputs);
  assert.equal((await fetch(new URL("unserved-control.js", server.url))).status, 404);
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    console.log(`Chromium ${browser.version()}`);
    await verifyTitleAction(await browser.newPage(), server.url.href);
    await verifyIntegrity(await browser.newPage(), server.url.href);
  } finally {
    await browser.close();
  }
} finally {
  await server.stop(true);
}
