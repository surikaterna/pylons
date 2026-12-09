import type { Page } from "playwright-core";
import { startFixture } from "../apps/fixture-server/main.js";
import { check, count, get, list, snapshots, waitFor } from "./demo-assert.js";
import { type Client, client } from "./demo-client.js";
import { validationPresentation } from "./demo-validation-presentation-e2e.js";

type Fixture = Awaited<ReturnType<typeof startFixture>>;

async function matchesReport(page: Page, consumer: Client, ...scopes: string[]): Promise<void> {
  const report = await consumer.command({ op: "report" });
  const entries = scopes.flatMap((scope) => snapshots(report, scope).map((entry) => ({ scope, entry })));
  const cards = page.locator("#lifecycle article");
  check((await cards.count()) === entries.length, "clarity-current-plan-selections");
  for (const [index, { scope, entry }] of entries.entries()) {
    const generation = get(entry, "generation");
    const definition = get(generation, "definition");
    const card = cards.nth(index);
    check((await card.getAttribute("data-plugin")) === get(definition, "pluginId"), "clarity-plugin-identity");
    check((await card.getAttribute("data-state")) === entry.state, "clarity-actual-state");
    const values = await card.locator("dd").allTextContents();
    check(
      JSON.stringify(values) ===
        JSON.stringify([
          get(definition, "definitionVersion"),
          entry.extensionId ?? "not available",
          get(generation, "generationId"),
          get(generation, "desiredRevision"),
          get(generation, "appliedRevision") ?? "not applied",
          "browser-demo",
          scope,
        ]),
      "clarity-exact-context-revisions",
    );
  }
}

async function initial(page: Page, consumer: Client, fixture: Fixture): Promise<void> {
  check((await page.locator("#lifecycle article").count()) === 3, "clarity-default-all-tenants");
  await checkRedraw(page);
  await matchesReport(page, consumer, "a");
  await timeline(page, consumer, "a");
  const titles = await page.locator("#lifecycle h4").allTextContents();
  check(titles.join() === "A · basic-validation · blocked", "clarity-initial-A");
  check((await page.locator("#lifecycle").textContent())?.includes("validation@1"), "clarity-real-contribution-label");
  await page.locator("#tenant").selectOption("b");
  await matchesReport(page, consumer, "b");
  check((await page.locator("#lifecycle article").count()) === 2, "clarity-selected-B-two-plugins");
  check((await page.locator("#lifecycle").textContent())?.includes("reference-validation@1"), "clarity-B-contribution-label");
  const proof = await consumer.command({ op: "report" });
  check(count(proof, "evaluation") === 0 && count(proof, "activation") === 0, "clarity-metadata-before-execution");
  check(!fixture.requests.some((path) => path.startsWith("artifacts/")), "clarity-zero-executable-requests");
  check((await page.locator("#lifecycle [aria-live], #lifecycle [role=status]").count()) === 0, "clarity-no-live-card-spam");
}

async function checkRedraw(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Profiler.enable");
    // Count calls in the served host without adding an observation port to the demo.
    await cdp.send("Profiler.startPreciseCoverage", { callCount: true });
    await page.locator("#lifecycle-filter").selectOption("selected");
    const { result } = await cdp.send("Profiler.takePreciseCoverage");
    const host = result.find(({ url }) => url === new URL("/host/browser.js", page.url()).href);
    const calls = host?.functions.find(({ functionName }) => functionName === "describe")?.ranges[0]?.count;
    check(calls === 2, `clarity-one-describe-per-tenant-on-redraw: ${calls}`);
  } finally {
    await cdp.detach();
  }
}

async function sourceWindow(page: Page, consumer: Client): Promise<void> {
  for (let index = 0; index < 130; index++) await consumer.command({ op: "refresh", tenant: "b" });
  const view = await consumer.command({ op: "diagnostics" });
  const sources = list(get(view, "sources"));
  check(sources.length === 128 && sources.every((entry) => get(entry, "scope") === "b"), "diagnostics-browser-source-retention");
  const lines = await page.locator('#lifecycle p:text-matches("^B plan:")').allTextContents();
  check(lines.length === 4, "diagnostics-browser-visible-source-window");
  for (const [index, entry] of sources.slice(-4).entries())
    check(lines[index]?.includes(` · ${get(entry, "operationId")} · `), "diagnostics-browser-visible-source-capture-order");
}

async function transitions(page: Page, consumer: Client, fixture: Fixture): Promise<void> {
  await page.locator("#tenant").selectOption("a");
  fixture.scopes.a.values["basic-validation"].initMode = "hold";
  await consumer.command({ op: "refresh", tenant: "a" });
  const artifact = "artifacts/basic-validation/browser.js";
  const init = "init/basic-validation/a";
  fixture.hold(artifact);
  fixture.hold(init);
  const pending = consumer.command({ op: "validate", token: "a-alice", document: { title: "four" } });
  await waitFor(() => fixture.requests.includes(artifact));
  await page.waitForSelector('#lifecycle article[data-state="loading"]');
  await matchesReport(page, consumer, "a");
  fixture.release(artifact);
  await waitFor(() => fixture.requests.includes(init));
  await page.waitForSelector('#lifecycle article[data-state="activating"]');
  await matchesReport(page, consumer, "a");
  await openFocusedCard(page);
  fixture.release(init);
  check(get(await pending, "code") === 0, "clarity-demand-valid");
  await page.waitForSelector('#lifecycle article[data-state="ready"]');
  check((await page.locator("#lifecycle details[open] > summary:focus").count()) === 1, "Q03-ready-keeps-focus-and-open");
  await page.keyboard.press("Enter");
  check((await page.locator("#lifecycle details[open]").count()) === 0, "Q03-retained-summary-remains-usable");
  await matchesReport(page, consumer, "a");
  await consumer.command({ op: "validate", token: "a-bob", document: { title: "four" } });
  check(count(await consumer.command({ op: "report" }), "activation", "basic-validation", "a") === 1, "clarity-warm-no-reactivation");
  await timeline(page, consumer, "a");
  const history = await page.locator("#lifecycle-timeline").textContent();
  check(history?.includes("loading") && history.includes("activating") && history.includes("ready=true"), "diagnostics-real-state-provider-history");
}

async function revisions(page: Page, consumer: Client, fixture: Fixture): Promise<void> {
  fixture.scopes.a.revision = "r2";
  await page.locator("#refresh").click();
  await page.locator('#lifecycle article[data-plugin="basic-validation"] dd').filter({ hasText: /^r2$/ }).waitFor({ state: "attached" });
  check((await page.locator("#refresh:focus").count()) === 1, "Q03-ordinary-redraw-does-not-steal-focus");
  await matchesReport(page, consumer, "a");
  await page.locator("#tenant").selectOption("b");
  const original = await consumer.command({ op: "validate", token: "b-bob", document: { title: "A long document title", reference: "REF-1" } });
  check(get(original, "code") === 0, "clarity-original-B-valid");
  fixture.scopes.b.revision = "r2";
  fixture.scopes.b.values["reference-required"].initMode = "partial-fail";
  await consumer.command({ op: "refresh", tenant: "b" });
  await page.waitForSelector('#lifecycle article[data-state="restart-required"]');
  await matchesReport(page, consumer, "b");
  const previous = await cardGenerations(page);
  check(previous.length === 2 && new Set(previous).size === 2, "clarity-two-B-generations-before-replacement");
  await openFocusedCard(page);
  fixture.scopes.b.version = "2";
  fixture.scopes.b.revision = "v2";
  await consumer.command({ op: "refresh", tenant: "b" });
  await consumer.command({ op: "validate", token: "b-alice", document: { title: "A long document title", reference: "REF-1" } });
  await checkReplacement(page, previous);
  await checkCardFallback(page, "Q03-replaced");
  await matchesReport(page, consumer, "b");
  await timeline(page, consumer, "b");
  await page.locator("#lifecycle-filter").selectOption("all");
  await matchesReport(page, consumer, "a", "b");
  await timeline(page, consumer, "a", "b");
  await page.locator("#lifecycle-filter").selectOption("selected");
}

function cardGenerations(page: Page): Promise<string[]> {
  return page.locator('#lifecycle article dt:text-is("Generation") + dd').allTextContents();
}

async function openFocusedCard(page: Page): Promise<void> {
  await page.locator("#lifecycle summary").first().focus();
  await page.keyboard.press("Enter");
  check((await page.locator("#lifecycle details[open] > summary:focus").count()) === 1, "Q03-native-focus-and-open");
}

async function checkCardFallback(page: Page, code: string): Promise<void> {
  check((await page.locator("#lifecycle h3:focus").count()) === 1, `${code}-focus-falls-back-to-heading`);
  check((await page.locator("#lifecycle details[open]").count()) === 0, `${code}-open-state-does-not-transfer`);
}

async function filterFocus(page: Page): Promise<void> {
  await page.locator("#lifecycle-filter").selectOption("all");
  await openFocusedCard(page);
  // Change the real filter without moving focus first, as an external view update would.
  await page.locator("#lifecycle-filter").evaluate((filter) => {
    if (!(filter instanceof HTMLSelectElement)) throw new Error("Q03-filter-missing");
    filter.value = "selected";
    filter.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await checkCardFallback(page, "Q03-filtered");
  await page.locator("#lifecycle-filter").selectOption("all");
  check((await page.locator("#lifecycle details[open]").count()) === 0, "Q03-filtered-state-not-cached");
  await page.locator("#lifecycle-filter").selectOption("selected");
}

async function checkReplacement(page: Page, previous: readonly string[]): Promise<void> {
  const current = await cardGenerations(page);
  check(
    previous.every((id) => !current.includes(id)),
    "clarity-former-B-generations-absent-from-cards",
  );
  check(current.length === 2 && new Set(current).size === 2, "clarity-two-B-replacement-generations");
  const lines = await page.locator("#lifecycle-timeline li").allTextContents();
  for (const id of previous) {
    check(
      lines.some((line) => line.endsWith(` ${id} state-changed stopped`)),
      "clarity-former-B-generation-stop-in-timeline",
    );
    check(
      lines.some((line) => line.includes(` ${id} provider-changed `) && line.endsWith(" ready=false")),
      "clarity-former-B-provider-withdrawn",
    );
  }
}

async function timeline(page: Page, consumer: Client, ...scopes: string[]): Promise<void> {
  const view = await consumer.command({ op: "diagnostics" });
  const expected = list(get(view, "events"))
    .filter((entry) => {
      const scope = get(entry, "scope");
      return typeof scope === "string" && scopes.includes(scope);
    })
    .slice(-40)
    .map((entry) => {
      const event = get(entry, "event");
      const snapshot = get(event, "snapshot");
      const generation = get(event, "kind") === "state-changed" ? get(snapshot, "generation") : get(event, "generation");
      const capability = get(event, "capability");
      const detail =
        get(event, "kind") === "state-changed"
          ? `${get(snapshot, "state")}${get(snapshot, "failureCode") ? ` / ${get(snapshot, "failureCode")}` : ""}`
          : `${get(capability, "capabilityId")}@${get(capability, "contractVersion")} ready=${get(event, "ready")}`;
      const at = get(entry, "at");
      check(typeof at === "number", "diagnostics-actual-host-event-timestamp");
      return `${new Date(at).toISOString()} ${get(entry, "scope")} ${get(get(generation, "definition"), "pluginId")} ${get(generation, "generationId")} ${get(event, "kind")} ${detail}`;
    });
  check(JSON.stringify(await page.locator("#lifecycle-timeline li").allTextContents()) === JSON.stringify(expected), "diagnostics-exact-capture-order-window");
  check((await page.locator("#lifecycle").textContent())?.includes("Host-provided security capability: ready"), "diagnostics-security-change-visible");
}

async function keyboard(page: Page): Promise<void> {
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.locator("#lifecycle-filter").focus();
    await page.keyboard.press("Home");
    check((await page.locator("#lifecycle h3").first().textContent())?.includes("Tenant A + B"), "diagnostics-keyboard-all-filter");
    await page.keyboard.press("End");
    check((await page.locator("#lifecycle h3").first().textContent())?.includes("Tenant B"), "diagnostics-keyboard-selected-filter");
    await page.locator("#tenant").focus();
    await page.keyboard.press("Home");
    check((await page.locator("#lifecycle h3").first().textContent())?.includes("Tenant A"), "clarity-keyboard-A");
    await page.keyboard.press("End");
    check((await page.locator("#lifecycle h3").first().textContent())?.includes("Tenant B"), "clarity-keyboard-B");
    await page.locator("#lifecycle summary").first().focus();
    await page.keyboard.press("Enter");
    check((await page.locator("#lifecycle details").first().getAttribute("open")) !== null, "clarity-keyboard-details");
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "clarity-responsive-width");
    await page.keyboard.press("Enter");
  }
}

async function failed(page: Page, consumer: Client, fixture: Fixture): Promise<void> {
  fixture.fail("artifacts/reference-required/browser.js");
  await page.locator("#tenant").selectOption("b");
  check(
    get(await consumer.command({ op: "validate", token: "b-alice", document: { title: "A long document title", reference: "REF-1" } }), "code") === 2,
    "clarity-real-load-failure",
  );
  await page.waitForSelector('#lifecycle article[data-state="failed"]');
  await matchesReport(page, consumer, "b");
  const text = await page.locator("#lifecycle").textContent();
  check(text?.includes("Failure code: load-failed") && !text.includes("SENTINEL"), "clarity-safe-failure-code-only");
}

async function run(failure: boolean): Promise<void> {
  const fixture = await startFixture();
  const consumer = await client("browser", fixture.origin);
  const page = consumer.page;
  check(page, "clarity-compiled-Chromium");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    page.setDefaultTimeout(2500);
    await initial(page, consumer, fixture);
    if (failure) await failed(page, consumer, fixture);
    else {
      await transitions(page, consumer, fixture);
      await revisions(page, consumer, fixture);
      await keyboard(page);
      await filterFocus(page);
      await sourceWindow(page, consumer);
    }
    await openFocusedCard(page);
    await consumer.command({ op: "shutdown" });
    check((await page.locator("#status:focus").count()) === 1, "Q03-focused-card-falls-back-to-shutdown-status");
    check(await page.locator("#tenant").isDisabled(), "clarity-closed-tenant-control");
    await page.locator("#tenant").dispatchEvent("change");
    check((await page.locator("#lifecycle").textContent()) === "", "clarity-no-post-shutdown-tenant-write");
    check(errors.length === 0, "clarity-no-page-errors");
  } finally {
    await consumer.command({ op: "shutdown" });
    await fixture.stop();
    await consumer.close();
  }
}

if (process.argv[2] !== "validation") {
  await run(false);
  await run(true);
}
if (process.argv[2] !== "lifecycle") await validationPresentation();
console.log("Compiled browser clarity: selected lifecycle and validation presentation checks passed.");
