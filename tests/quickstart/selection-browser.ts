import assert from "node:assert/strict";
import { cp, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parsePluginPackage } from "@pylons/contracts";
import { chromium, type Page } from "playwright-core";
import { fields, rows, text } from "../../examples/host-plugin-quickstart/catalog-fields.js";
import { definitionDigest } from "../../examples/host-plugin-quickstart/operator-catalog.js";
import { serveEditor } from "../../examples/host-plugin-quickstart/serve.js";

const slug = "@pylons-demo/slugify-title";
const alternatePath = "/artifacts/alternate.js";
const alternateContainer = "fixture_alternate_slugify";
const title = "hello WORLD";
const catalog = "/catalog.json";

async function alternateRelease(directory: string, release: Record<string, unknown>) {
  const declarationPath = join(directory, "declarations/slugify-title.package.json");
  const declaration: unknown = await Bun.file(declarationPath).json();
  assert.ok(declaration && typeof declaration === "object" && "pylons" in declaration);
  const pylons = declaration.pylons;
  assert.ok(pylons && typeof pylons === "object" && "extensions" in pylons);
  const [extension] = rows(pylons.extensions, "extensions");
  assert.ok(extension && typeof extension === "object");
  const alternateExtension = { ...extension, id: "alternate-provider", artifactKey: "alternate-factory" };
  const pkg = { ...declaration, pylons: { ...pylons, extensions: [extension, alternateExtension] } };
  const parsed = parsePluginPackage(pkg);
  assert.ok(parsed.success);
  await Bun.write(declarationPath, JSON.stringify(pkg));
  const source = await Bun.file(join(directory, text(release.artifactPath, "artifactPath"))).text();
  const script = `${source.replaceAll(text(release.container, "container"), alternateContainer)}\nglobalThis.fixtureAlternateEvaluated = true;\n`;
  await Bun.write(join(directory, alternatePath), script);
  const releaseForAlternate = {
    ...release,
    extensionId: alternateExtension.id,
    artifactKey: alternateExtension.artifactKey,
    artifactPath: alternatePath,
    container: alternateContainer,
    digest: new Bun.CryptoHasher("sha256").update(script).digest("hex"),
  };
  return { definitionSha256: await definitionDigest(parsed.data), alternate: releaseForAlternate, script };
}

async function prepare(install: string, directory: string) {
  await cp(install, directory, { recursive: true });
  const operatorPath = join(directory, "operator.json");
  const operator = fields(await Bun.file(operatorPath).json(), ["schemaVersion", "trustedPublisherIds", "approvals"]);
  const approvals = rows(operator.approvals, "approvals").map((entry) => fields(entry, ["definition", "definitionSha256", "releases"]));
  const slugApproval = approvals.find(({ definition }) => fields(definition, ["pluginId", "definitionVersion"]).pluginId === slug);
  assert.ok(slugApproval);
  const [original] = rows(slugApproval.releases, "releases");
  assert.ok(original && typeof original === "object");
  const release = Object.fromEntries(Object.entries(original));
  const { definitionSha256, alternate, script } = await alternateRelease(directory, release);
  async function select(releases: readonly unknown[]) {
    const next = approvals.map((entry) => (entry === slugApproval ? { ...entry, definitionSha256, releases } : entry));
    const pending = `${operatorPath}.next`;
    await Bun.write(pending, JSON.stringify({ ...operator, approvals: next }));
    await rename(pending, operatorPath);
  }
  return { select, release, alternate, script };
}

function counts(page: Page) {
  return Promise.all([
    page.locator("#diagnostics").getAttribute("data-load-attempts"),
    page
      .locator("#diagnostics li")
      .filter({ hasText: /^Load ·/ })
      .count(),
    page
      .locator("#diagnostics li")
      .filter({ hasText: /^Invoke · success/ })
      .count(),
    page.evaluate(() => Reflect.has(globalThis, "fixtureAlternateEvaluated")),
  ]);
}

async function exercise(page: Page, origin: string, switchSelection: () => Promise<void>, restoreBytes: () => Promise<void>) {
  const paths: string[] = [];
  page.on("request", (request) => paths.push(request.url().startsWith("blob:") ? "blob" : new URL(request.url()).pathname));
  await page.goto(origin);
  await page.getByLabel("Document title").fill(title);
  await page.getByText("Title actions", { exact: true }).press("Enter");
  const button = page.getByRole("button", { name: "Generate URL slug" });
  const result = page.locator("#action-result");
  await button.press("Enter");
  await result.getByText("hello-world", { exact: true }).waitFor();
  assert.deepEqual(await counts(page), ["1", 1, 1, false]);
  const staleButton = await button.elementHandle();
  await switchSelection();
  const refresh = page.getByRole("button", { name: "Refresh title actions" });
  const before = paths.length;
  // Keep the action focused while the operator snapshot is explicitly refreshed.
  await refresh.dispatchEvent("click");
  await page
    .locator("#discovery")
    .getByText(/^Could not refresh/)
    .waitFor();
  assert.equal((await fetch(new URL(alternatePath, origin))).status, 404);
  assert.ok(await staleButton.evaluate((node) => node === document.activeElement));
  await staleButton.dispatchEvent("click");
  await result.getByText("hello-world", { exact: true }).waitFor();
  assert.deepEqual(await counts(page), ["1", 1, 1, false]);
  await restoreBytes();
  await refresh.dispatchEvent("click");
  await page.locator("#discovery").getByText("Title action discovery complete.").waitFor();
  assert.equal(await staleButton.evaluate((node) => node.isConnected), false);
  assert.ok(await refresh.evaluate((node) => node === document.activeElement));
  await staleButton.dispatchEvent("click");
  assert.match((await result.textContent()) ?? "", /Choose an action again from the refreshed menu/);
  assert.deepEqual(paths.slice(before), [catalog, catalog]);
  await button.click();
  await result.getByText("hello-world", { exact: true }).waitFor();
  assert.deepEqual(await counts(page), ["2", 2, 1, true]);
  assert.deepEqual(paths.slice(before), [catalog, catalog, alternatePath, "blob"]);
  assert.equal(await page.getByLabel("Document title").inputValue(), title);
  assert.equal(page.url(), origin);
  console.log(JSON.stringify({ case: "new approved release must verify; stale gesture rejected; fresh selection invokes B", paths }));
}

const [install, directory] = process.argv.slice(2);
if (!install || !directory) throw new Error("Expected private packed install and selection fixture directories");
const { select, release, alternate, script } = await prepare(install, directory);
await select([release, { ...alternate, artifactVersion: "3.0.0" }]);
await assert.rejects(() => serveEditor(0, directory), /Conflicting MF artifact versions/);
await select([release]);
const { server } = await serveEditor(0, directory);
try {
  const file = join(directory, alternatePath);
  await writeFile(file, script.replace("true", "false"));
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    await exercise(
      await browser.newPage(),
      server.url.href,
      () => select([alternate]),
      () => writeFile(file, script),
    );
  } finally {
    await browser.close();
  }
} finally {
  await server.stop(true);
}
