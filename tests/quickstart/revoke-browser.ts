import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { fields, rows } from "../../examples/host-plugin-quickstart/catalog-fields.js";
import { serveEditor } from "../../examples/host-plugin-quickstart/serve.js";

const slugPath = "/artifacts/slugify-title.js";
const slug = (page: Page) => page.getByRole("button", { name: "Generate URL slug" });
const result = (page: Page) => page.locator("#action-result");
const successes = (page: Page) => page.locator("#diagnostics li").filter({ hasText: /^Invoke · success/ });

// Extend a private approved test release, not the editor or the checked loader.
const invocationProbe = `
(() => {
  const container = example_slugify_title;
  const get = container.get.bind(container);
  example_slugify_title = { init: container.init.bind(container), async get(...args) {
    const exports = await get(...args);
    return () => {
      const { factory } = exports();
      return { factory: {
        activate(context) {
          return factory.activate({ ...context, providers: {
            register(capability, provider) {
              return context.providers.register(capability, {
                async invoke(input, call) {
                  if (input !== "Held Title") return provider.invoke(input, call);
                  document.documentElement.dataset.heldInvocation = "yes";
                  const removal = call.cancellation.onCancel(() => {
                    document.documentElement.dataset.cancelledInvocation = "yes";
                  });
                  await new Promise(resolve => { globalThis.finishFixtureInvocation = resolve; });
                  removal.dispose();
                  document.documentElement.dataset.lateInvocation = "yes";
                  return { success: true, data: "stale output" };
                }
              });
            }
          } });
        }
      } };
    };
  } };
})();
`;

async function prepare(install: string, directory: string) {
  await cp(install, directory, { recursive: true });
  const path = join(directory, slugPath);
  const script = `${await Bun.file(path).text()}\n${invocationProbe}`;
  assert.ok(Buffer.byteLength(script) <= 16_384);
  await Bun.write(path, script);
  const digest = new Bun.CryptoHasher("sha256").update(script).digest("hex");
  const operatorPath = join(directory, "operator.json");
  const operator = fields(await Bun.file(operatorPath).json(), ["schemaVersion", "trustedPublisherIds", "approvals"]);
  const approvals = rows(operator.approvals, "approvals").map((raw) => {
    const approval = fields(raw, ["definition", "definitionSha256", "releases"]);
    const releases = rows(approval.releases, "releases").map((row) => {
      assert.ok(row && typeof row === "object");
      return "artifactPath" in row && row.artifactPath === slugPath ? { ...row, digest } : row;
    });
    return { ...approval, releases };
  });
  await Bun.write(operatorPath, JSON.stringify({ ...operator, approvals }));
}

async function open(page: Page, origin: string) {
  const paths: string[] = [];
  page.on("request", (request) => paths.push(request.url().startsWith("blob:") ? "blob" : new URL(request.url()).pathname));
  await page.goto(origin);
  await page.getByLabel("Document title").fill("Held Title");
  await page.getByText("Title actions", { exact: true }).press("Enter");
  await slug(page).waitFor();
  return paths;
}

async function revoke(page: Page) {
  await page.getByRole("button", { name: "Revoke title action access" }).click();
  await page
    .locator("#discovery")
    .getByText(/^Title action access revoked/)
    .waitFor();
  assert.equal(await page.locator("#actions button").count(), 0);
  assert.equal(await result(page).textContent(), "");
}

async function recover(page: Page, label: string, output: string) {
  await page.getByRole("button", { name: "Refresh title actions" }).press("Enter");
  const action = page.getByRole("button", { name: label });
  await action.waitFor();
  assert.equal(await successes(page).count(), 0);
  assert.equal(await result(page).textContent(), "");
  await page.getByLabel("Document title").fill("Fresh Title");
  await action.press("Enter");
  await result(page).getByText(output, { exact: true }).waitFor();
  assert.equal(await successes(page).count(), 1);
}

async function heldDemand(page: Page, origin: string) {
  const paths = await open(page, origin);
  const seen = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(`**${slugPath}`, async (route) => {
    seen.resolve();
    await release.promise;
    await route.abort().catch(() => {});
  });
  await slug(page).press("Enter");
  await seen.promise;
  const failed = page.waitForEvent("requestfailed", (request) => new URL(request.url()).pathname === slugPath);
  try {
    await revoke(page);
    await failed;
  } finally {
    release.resolve();
  }
  await page.unrouteAll({ behavior: "wait" });
  assert.equal(await page.evaluate(() => Reflect.has(globalThis, "example_slugify_title")), false);
  assert.deepEqual(paths, ["/", "/editor.js", "/catalog.json", slugPath]);
  await recover(page, "Convert to title case", "Fresh Title");
  assert.deepEqual(paths.slice(4), ["/catalog.json", "/artifacts/title-case.js", "blob"]);
  assert.equal(await page.evaluate(() => Reflect.has(globalThis, "example_title_case")), true);
  console.log(JSON.stringify({ case: "revoke cancels held executable demand; fresh sibling gesture runs", paths }));
}

async function heldInvoke(page: Page, origin: string) {
  const paths = await open(page, origin);
  await slug(page).press("Enter");
  await page.locator("html[data-held-invocation=yes]").waitFor();
  await revoke(page);
  await page.locator("html[data-cancelled-invocation=yes]").waitFor();
  await page.evaluate(() => Reflect.apply(Reflect.get(globalThis, "finishFixtureInvocation"), globalThis, []));
  await page.locator("html[data-late-invocation=yes]").waitFor();
  assert.equal(await result(page).textContent(), "");
  assert.deepEqual(paths, ["/", "/editor.js", "/catalog.json", slugPath, "blob"]);
  await recover(page, "Generate URL slug", "fresh-title");
  assert.deepEqual(paths.slice(5), ["/catalog.json"]);
  console.log(JSON.stringify({ case: "revoke cancels held invocation; late result ignored; explicit same release recovery", paths }));
}

const [install, directory] = process.argv.slice(2);
if (!install || !directory) throw new Error("Expected private packed install and revoke fixture directories");
await prepare(install, directory);
const { server } = await serveEditor(0, directory);
try {
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    await heldDemand(await browser.newPage(), server.url.href);
    await heldInvoke(await browser.newPage(), server.url.href);
  } finally {
    await browser.close();
  }
} finally {
  await server.stop(true);
}
