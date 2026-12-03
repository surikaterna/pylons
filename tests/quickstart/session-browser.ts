import assert from "node:assert/strict";
import { cp, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, chromium, type Page, type Route } from "playwright-core";
import { fields, rows } from "../../examples/host-plugin-quickstart/catalog-fields.js";
import { grantLifetime } from "../../examples/host-plugin-quickstart/grant.js";
import { serveEditor } from "../../examples/host-plugin-quickstart/serve.js";

const catalog = "/catalog.json";
const slug = "Generate URL slug";
const sibling = "Convert to title case";
const title = "hello WORLD";

async function open(browser: Browser, origin: string, options: { holdExpiry?: boolean; captureGrant?: boolean } = {}) {
  const page = await (await browser.newContext()).newPage();
  let grant: string | undefined;
  const capture = async (route: Route) => {
    const response = await route.fetch();
    grant = await response.text();
    await route.fulfill({ response, body: grant });
  };
  if (options.captureGrant) await page.route(`**${catalog}`, capture, { times: 1 });
  await page.addInitScript(() => {
    window.addEventListener("pageshow", ({ persisted }) => {
      document.documentElement.dataset.restored = String(persisted);
    });
  });
  if (options.holdExpiry) {
    // Model a missed expiry callback independently of Chromium's headless timer throttling.
    await page.addInitScript(() => {
      const schedule = window.setTimeout;
      Object.defineProperty(window, "setTimeout", {
        value(handler: TimerHandler, delay?: number, ...args: unknown[]) {
          if (typeof handler === "function" && delay !== undefined && delay >= 55_000 && delay <= 60_000) {
            document.documentElement.dataset.heldExpiry = "yes";
            return schedule(() => {}, delay);
          }
          return schedule(handler, delay, ...args);
        },
      });
    });
  }
  const paths: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => paths.push(request.url().startsWith("blob:") ? "blob" : new URL(request.url()).pathname));
  const initial = page.waitForResponse((response) => new URL(response.url()).pathname === catalog);
  await page.goto(origin);
  const response = await initial;
  assert.equal(response.headers()["cache-control"], "no-store");
  await page.locator("#discovery").getByText("Title action discovery complete.").waitFor();
  await page.getByLabel("Document title").fill(title);
  await page.getByText("Title actions", { exact: true }).click();
  assert.deepEqual(paths, ["/", "/editor.js", catalog]);
  assert.equal(await page.getByRole("button", { name: sibling }).count(), 1);
  return { page, paths, errors, grant };
}

type Trace = Awaited<ReturnType<typeof open>>;
const action = (page: Page) => page.getByRole("button", { name: slug });
const result = (page: Page) => page.locator("#action-result");
const role = (page: Page) => page.getByLabel("Local example role");
const loads = (page: Page) => page.locator("#diagnostics").getAttribute("data-load-attempts");
const successes = (page: Page) => page.locator("#diagnostics li").filter({ hasText: /^Invoke · success/ });

async function runSlug(page: Page) {
  await action(page).press("Enter");
  await result(page).getByText("hello-world", { exact: true }).waitFor();
}

async function assertInPlace(trace: Trace, calls: number, execution: string[]) {
  const { page, paths, errors } = trace;
  assert.deepEqual(
    paths.filter((path) => path === "/" || path === "/editor.js"),
    ["/", "/editor.js"],
  );
  assert.deepEqual(
    paths.filter((path) => path.startsWith("/artifacts/") || path === "blob"),
    execution,
  );
  assert.equal(await successes(page).count(), calls);
  assert.equal(await page.getByLabel("Document title").inputValue(), title);
  assert.equal(await page.evaluate(() => Reflect.has(globalThis, "example_title_case")), false);
  assert.deepEqual(errors, []);
}

async function positive(cold: Trace, warm: Trace, suspended: Trace, origin: string) {
  const fetches = ["/artifacts/slugify-title.js", "blob"];
  for (const [trace, alreadyWarm, alreadyBackground] of [
    [cold, false, false],
    [warm, true, false],
    [suspended, false, true],
  ] as const) {
    const { page, paths } = trace;
    await runSlug(page);
    await assertInPlace(trace, alreadyWarm ? 2 : 1, fetches);
    assert.deepEqual(paths, alreadyWarm ? ["/", "/editor.js", catalog, ...fetches, catalog] : ["/", "/editor.js", catalog, catalog, ...fetches]);
    assert.equal(await loads(page), alreadyWarm ? "2" : "1");
    assert.equal(await role(page).inputValue(), "local-editor");
    assert.ok(await action(page).evaluate((node) => node === document.activeElement));
    assert.equal(page.url(), origin);
    console.log(
      JSON.stringify({
        case: alreadyWarm ? "warm expiry" : alreadyBackground ? "suspended without expiry callback" : "first deliberate demand after idle",
        paths,
      }),
    );
  }
  const { page, paths } = warm;
  const before = paths.length;
  await page.reload();
  await page.locator("#discovery").getByText("Title action discovery complete.").waitFor();
  assert.deepEqual(paths.slice(before), ["/", "/editor.js", catalog]);
  assert.equal(await loads(page), "0");
  assert.equal(await successes(page).count(), 0);
  assert.equal(await page.evaluate(() => Reflect.has(globalThis, "example_slugify_title")), false);
  console.log(JSON.stringify({ case: "explicit reload cold", paths: paths.slice(before) }));
}

async function negative(trace: Trace, warm: boolean, label: string, status: number) {
  const { page, paths } = trace;
  const renewal = page.waitForResponse((response) => new URL(response.url()).pathname === catalog);
  await action(page).click();
  await result(page)
    .getByText(/^Action unavailable/)
    .waitFor();
  assert.equal((await renewal).status(), status);
  await assertInPlace(trace, warm ? 1 : 0, warm ? ["/artifacts/slugify-title.js", "blob"] : []);
  assert.equal(await loads(page), warm ? "1" : "0");
  assert.equal(paths.filter((path) => path === catalog).length, 2);
  assert.equal(await action(page).count(), 0);
  console.log(JSON.stringify({ case: label, status, paths }));
}

async function timeoutControl(trace: Trace) {
  const { page, paths } = trace;
  await page.route(`**${catalog}`, () => {});
  await action(page).click();
  await result(page)
    .getByText(/^Action unavailable/)
    .waitFor();
  await assertInPlace(trace, 0, []);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.getByRole("button", { name: "Refresh title actions" }).click();
  await action(page).waitFor();
  assert.equal(await successes(page).count(), 0);
  assert.deepEqual(paths, ["/", "/editor.js", catalog, catalog, catalog]);
  await runSlug(page);
  await assertInPlace(trace, 1, ["/artifacts/slugify-title.js", "blob"]);
  console.log(JSON.stringify({ case: "hung read times out; explicit metadata refresh remains cold", paths }));
}

async function backForward(browser: Browser, origin: string) {
  const { page, paths } = await open(browser, origin);
  await role(page).selectOption("local-reader");
  await action(page).focus();
  await page.goto(new URL("/no-such-page", origin).href);
  await page.goBack({ waitUntil: "commit" });
  await page.waitForFunction(() => document.documentElement.dataset.restored === "true", undefined, { timeout: 3_000 });
  assert.equal(await page.getByLabel("Document title").inputValue(), title);
  assert.equal(await role(page).inputValue(), "local-reader");
  assert.ok(await action(page).evaluate((node) => node === document.activeElement));
  const returned = paths.length;
  await action(page).press("Enter");
  await result(page)
    .getByText(/^Action denied/)
    .waitFor();
  assert.equal(paths.length, returned);
  await role(page).selectOption("local-editor");
  await runSlug(page);
  assert.deepEqual(paths.slice(returned), [catalog, "/artifacts/slugify-title.js", "blob"]);
  assert.equal(await successes(page).count(), 1);
  assert.equal(page.url(), origin);
  console.log(JSON.stringify({ case: "Chromium BFCache restored in place", paths }));
}

async function roleControl(trace: Trace) {
  const { page, paths } = trace;
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(`**${catalog}`, async (route) => {
    reached.resolve();
    await release.promise;
    await route.continue();
  });
  await role(page).selectOption("local-reader");
  await action(page).click();
  await result(page)
    .getByText(/^Action denied/)
    .waitFor();
  assert.deepEqual(paths, ["/", "/editor.js", catalog]);
  await role(page).selectOption("local-editor");
  await action(page).click();
  await reached.promise;
  await action(page).click(); // Another gesture while the grant is pending never queues a dispatch.
  await role(page).selectOption("local-reader");
  release.resolve();
  await result(page)
    .getByText(/^Action denied/)
    .waitFor();
  await assertInPlace(trace, 0, []);
  assert.equal(await loads(page), "0");
  assert.deepEqual(paths, ["/", "/editor.js", catalog, catalog]);
  await page.unrouteAll({ behavior: "wait" });
  await role(page).selectOption("local-editor");
  await runSlug(page);
  await assertInPlace(trace, 1, ["/artifacts/slugify-title.js", "blob"]);
  console.log(JSON.stringify({ case: "roles before and during grant read; busy gesture ignored; explicit recovery", paths }));
}

async function changeOperator(directory: string, mode: "revoke" | "incompatible" | "missing") {
  const path = join(directory, "operator.json");
  if (mode === "missing") {
    await rename(path, `${path}.prior`);
    return;
  }
  const operator = fields(await Bun.file(path).json(), ["schemaVersion", "trustedPublisherIds", "approvals"]);
  const approvals = rows(operator.approvals, "approvals").flatMap((raw) => {
    const entry = fields(raw, ["definition", "definitionSha256", "releases"]);
    const { pluginId } = fields(entry.definition, ["pluginId", "definitionVersion"]);
    if (pluginId !== "@pylons-demo/slugify-title") return [entry];
    if (mode === "revoke") return [];
    return [
      {
        ...entry,
        releases: rows(entry.releases, "releases").map((release) => {
          assert.ok(release && typeof release === "object");
          return { ...release, exportName: "another_factory" };
        }),
      },
    ];
  });
  await writeFile(path, JSON.stringify({ ...operator, approvals }));
}

async function prepare(install: string, browser: Browser) {
  const modes = ["revoke", "incompatible", "missing"] as const;
  const originHost = await serveEditor(0, install);
  const origin = originHost.server.url.href;
  const hosts = [originHost.server];
  try {
    const cases = [];
    for (const mode of modes) {
      const directory = `${install}-${mode}`;
      await cp(install, directory, { recursive: true });
      const host = await serveEditor(0, directory);
      hosts.push(host.server);
      cases.push({ mode, directory, trace: await open(browser, host.server.url.href) });
    }
    return { hosts, cases, origin };
  } catch (error) {
    await Promise.all(hosts.map((server) => server.stop(true)));
    throw error;
  }
}

async function idleInBackground(page: Page) {
  assert.equal(await page.locator("html").getAttribute("data-held-expiry"), "yes");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  const other = await page.context().newPage();
  await other.bringToFront();
  assert.equal(await page.evaluate(() => document.hasFocus()), false);
  const start = performance.now();
  await Bun.sleep(grantLifetime + 5_000);
  const elapsedIdleMilliseconds = Math.round(performance.now() - start);
  assert.ok(elapsedIdleMilliseconds > grantLifetime);
  await page.bringToFront();
  assert.equal(await page.evaluate(() => document.hasFocus()), true);
  await other.close();
  console.log(JSON.stringify({ elapsedIdleMilliseconds, backgroundTab: true, expiryCallbackWithheld: true }));
}

async function exercise(install: string, browser: Browser) {
  const { hosts, cases, origin } = await prepare(install, browser);
  try {
    await backForward(browser, origin);
    const [cold, warm, suspended, replay, roleTrace, timeout] = await Promise.all([
      open(browser, origin),
      open(browser, origin),
      open(browser, origin, { holdExpiry: true }),
      open(browser, origin, { captureGrant: true }),
      open(browser, origin),
      open(browser, origin),
    ]);
    const revoked = cases.find(({ mode }) => mode === "revoke");
    assert.ok(revoked);
    await runSlug(revoked.trace.page);
    await runSlug(warm.page);
    await idleInBackground(suspended.page);
    const grant = replay.grant;
    assert.ok(grant);
    await replay.page.route(`**${catalog}`, (route) => route.fulfill({ contentType: "application/json", body: grant }));
    await Promise.all([
      positive(cold, warm, suspended, origin),
      negative(replay, false, "expired-on-arrival replay", 200),
      roleControl(roleTrace),
      timeoutControl(timeout),
      ...cases.map(async ({ mode, directory, trace }) => {
        await changeOperator(directory, mode);
        await negative(trace, mode === "revoke", mode, mode === "revoke" ? 200 : 503);
      }),
    ]);
  } finally {
    await Promise.all(hosts.map((server) => server.stop(true)));
  }
}

const install = process.argv[2];
if (!install) throw new Error("Expected private packed install directory");
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"], ignoreDefaultArgs: ["--disable-back-forward-cache"] });
try {
  await exercise(install, browser);
} finally {
  await browser.close();
}
