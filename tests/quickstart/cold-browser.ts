import assert from "node:assert/strict";
import { chromium, type Page } from "playwright-core";
import { approvals, artifactPath } from "../../examples/host-plugin-quickstart/operator-catalog.js";
import { serveEditor } from "../../examples/host-plugin-quickstart/serve.js";

const canary = "globalThis.__titleArtifactEvaluated = true;";

function evaluated(page: Page) {
  return page.evaluate(() => Reflect.get(globalThis, "__titleArtifactEvaluated") === true);
}

async function exerciseEditor(page: Page, origin: string) {
  await page.goto(origin);
  await page.getByRole("status").getByText("Title action discovery complete.").waitFor();
  const title = page.getByRole("textbox", { name: "Document title" });
  await title.focus();
  await title.fill("An edited title");
  await page.keyboard.press("Tab");
  const menu = page.getByText("Title actions", { exact: true });
  assert.equal(await menu.evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press("Enter");
  const action = page.getByRole("button", { name: "Generate URL slug" });
  await action.waitFor();
  assert.equal(await action.isDisabled(), true);
  const reason = await action.getAttribute("aria-describedby");
  assert.ok(reason && /^action-reason-[0-9]+$/.test(reason));
  assert.match((await page.locator(`#${reason}`).textContent()) ?? "", /Execution is not connected/);
  assert.equal(await title.inputValue(), "An edited title");
  assert.equal(await page.locator("#diagnostics").getAttribute("data-load-attempts"), "0");
}

async function proveColdDiscovery(page: Page, origin: string) {
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("pageerror", (error) => errors.push(error.message));
  const artifact = new URL(artifactPath, origin).href;
  const binding = approvals.flatMap(({ bindings }) => bindings).find(({ locator }) => locator === artifactPath);
  assert.equal(binding?.integrity.digest, new Bun.CryptoHasher("sha256").update(canary).digest("hex"));
  await page.route(artifact, (route) => route.fulfill({ contentType: "application/javascript", body: canary }));

  await exerciseEditor(page, origin);
  const coldRequests = requests.slice();
  assert.deepEqual(coldRequests, [origin, new URL("editor.js", origin).href]);
  assert.equal(await evaluated(page), false);
  assert.deepEqual(errors, []);

  // The positive control exists only in this browser test, not the app server.
  await page.addScriptTag({ url: artifact });
  assert.equal(requests.includes(artifact), true);
  assert.equal(await evaluated(page), true);
  console.log(
    JSON.stringify({
      coldRequests,
      executableArtifactRequests: 0,
      coreLoaderCalls: 0,
      coldEvaluated: false,
      canaryEvaluated: true,
      action: "Generate URL slug",
    }),
  );
}

const server = await serveEditor(0);
try {
  assert.equal((await fetch(new URL(artifactPath, server.url))).status, 404);
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    console.log(`Chromium ${browser.version()}`);
    await proveColdDiscovery(await browser.newPage(), server.url.href);
  } finally {
    await browser.close();
  }
} finally {
  await server.stop(true);
}
