import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { parsePluginPackage } from "@pylons/contracts";
import { chromium, type Page } from "playwright-core";
import { fields, rows } from "../../examples/host-plugin-quickstart/catalog-fields.js";
import { definitionDigest } from "../../examples/host-plugin-quickstart/operator-catalog.js";
import { serveEditor } from "../../examples/host-plugin-quickstart/serve.js";

const slug = (page: Page) => page.getByRole("button", { name: "Generate URL slug" });
const catalog = "/catalog.json";
const remote = "/artifacts/slugify-title.js";
const loads = (page: Page) => page.locator("#diagnostics").getAttribute("data-load-attempts");
const discovery = (page: Page) => page.locator("#discovery");

async function revise(directory: string) {
  const declarationPath = join(directory, "declarations/slugify-title.package.json");
  const pkg: unknown = await Bun.file(declarationPath).json();
  assert.ok(pkg && typeof pkg === "object" && "pylons" in pkg);
  const { pylons } = pkg;
  assert.ok(pylons && typeof pylons === "object" && "contributions" in pylons);
  const [contribution] = rows(pylons.contributions, "contributions");
  assert.ok(contribution && typeof contribution === "object" && "metadata" in contribution);
  const metadata = fields(contribution.metadata, ["label", "owner", "pointId", "pointVersion"]);
  const reordered = Object.fromEntries(Object.entries(metadata).reverse());
  const next = { ...pkg, pylons: { ...pylons, contributions: [{ ...contribution, metadata: reordered }] } };
  const parsed = parsePluginPackage(next);
  assert.ok(parsed.success);
  const definitionSha256 = await definitionDigest(parsed.data);
  const operatorPath = join(directory, "operator.json");
  const operator = fields(await Bun.file(operatorPath).json(), ["schemaVersion", "trustedPublisherIds", "approvals"]);
  const approvals = rows(operator.approvals, "approvals").map((row) => fields(row, ["definition", "definitionSha256", "releases"]));
  const prior = approvals.find(({ definition }) => fields(definition, ["pluginId", "definitionVersion"]).pluginId === parsed.data.identity.pluginId);
  assert.ok(prior);
  assert.notEqual(prior.definitionSha256, definitionSha256);
  const [release] = rows(prior.releases, "releases");
  assert.ok(release && typeof release === "object" && "expose" in release && typeof release.expose === "string");
  const originalExpose = release.expose;
  return async (expose = originalExpose) => {
    const revised = approvals.map((entry) => (entry === prior ? { ...entry, definitionSha256, releases: [{ ...release, expose }] } : entry));
    await Bun.write(declarationPath, JSON.stringify(next));
    await Bun.write(operatorPath, JSON.stringify({ ...operator, approvals: revised }));
  };
}

async function open(page: Page, origin: string) {
  const paths: string[] = [];
  page.on("request", (request) => paths.push(request.url().startsWith("blob:") ? "blob" : new URL(request.url()).pathname));
  await page.goto(origin);
  await discovery(page).getByText("Title action discovery complete.", { exact: true }).waitFor();
  await page.getByText("Title actions", { exact: true }).press("Enter");
  await page.getByLabel("Document title").fill("Reordered Title");
  return paths;
}

async function refresh(page: Page) {
  const response = page.waitForResponse((response) => new URL(response.url()).pathname === catalog);
  await page.getByRole("button", { name: "Refresh title actions" }).dispatchEvent("click");
  assert.equal((await response).status(), 200, "The server issued the approved candidate; acceptance is decided in the editor");
}

async function rejectMapping(page: Page) {
  const button = await slug(page).elementHandle();
  await button.focus();
  await refresh(page);
  await discovery(page)
    .getByText(/^Could not refresh/)
    .waitFor();
  assert.ok(await button.evaluate((node) => node.isConnected && node === document.activeElement));
  await page.getByText("Action diagnostics", { exact: true }).click();
  await page.getByText("Refresh · incompatible-mf-mapping", { exact: true }).waitFor();
}

async function invokeSlug(page: Page) {
  await slug(page).press("Enter");
  await page.locator("#action-result").getByText("reordered-title", { exact: true }).waitFor();
}

async function verify(warm: Page, cold: Page, fresh: Page, origin: string, reviseMapping: Awaited<ReturnType<typeof revise>>) {
  const warmPaths = await open(warm, origin);
  const coldPaths = await open(cold, origin);
  await invokeSlug(warm);
  await reviseMapping("./missing");
  await rejectMapping(warm);
  await rejectMapping(cold);
  assert.equal(await loads(warm), "1");
  assert.equal(await loads(cold), "0");
  await invokeSlug(warm);
  await invokeSlug(cold);
  assert.deepEqual(warmPaths.slice(3), [remote, "blob", catalog]);
  assert.deepEqual(coldPaths.slice(3), [catalog, remote, "blob"]);

  // With no incumbent, the first grant selects the new expose, not the old working export.
  const freshPaths = await open(fresh, origin);
  assert.deepEqual(freshPaths, ["/", "/editor.js", catalog]);
  await slug(fresh).press("Enter");
  await fresh
    .locator("#action-result")
    .getByText(/^Action failed/)
    .waitFor();
  assert.equal(await loads(fresh), "1");
  assert.deepEqual(freshPaths.slice(3), [remote, "blob"]);

  const old = await slug(warm).elementHandle();
  await reviseMapping();
  await refresh(warm);
  await discovery(warm).getByText("Title action discovery complete.", { exact: true }).waitFor();
  assert.equal(await old.evaluate((node) => node.isConnected), false, "The newly approved ordered digest still changes action identity");
  await invokeSlug(warm);
  assert.equal(await loads(warm), "1");
  assert.deepEqual(warmPaths.slice(3), [remote, "blob", catalog, catalog]);
  console.log(JSON.stringify({ case: "mapping change rejected before warm/cold replacement; reorder alone accepted", warmPaths, coldPaths, freshPaths }));
}

const [install, directory] = process.argv.slice(2);
if (!install || !directory) throw new Error("Expected private packed install and mapping fixture directories");
await cp(install, directory, { recursive: true });
const reviseMapping = await revise(directory);
const { server } = await serveEditor(0, directory);
try {
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    await verify(await browser.newPage(), await browser.newPage(), await browser.newPage(), server.url.href, reviseMapping);
  } finally {
    await browser.close();
  }
} finally {
  await server.stop(true);
}
