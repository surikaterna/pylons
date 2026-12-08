import type { Page } from "playwright-core";
import { startFixture } from "../apps/fixture-server/main.js";
import { check, count, get, waitFor } from "./demo-assert.js";
import { type Client, client } from "./demo-client.js";

type Fixture = Awaited<ReturnType<typeof startFixture>>;
type Edit = "tenant" | "session" | "title" | "reference";
type Mode = Edit | "newer-success" | "newer-denied" | "old-load-error" | "old-denied" | "same-form" | "fixture" | "refresh" | "signout" | "shutdown";
const init = "init/basic-validation/a";
const referenceInit = "init/reference-required/b";
const denied = "Infrastructure or authorization failed";

async function submit(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Validate locally" }).click();
}

async function status(page: Page, expected: string, label: string): Promise<void> {
  const actual = await page.getByRole("status").textContent();
  check(actual === expected, `Q08-${label}: expected "${expected}", was "${actual}"`);
}

async function waitStatus(page: Page, expected: string): Promise<void> {
  await page.waitForFunction((text) => document.getElementById("status")?.textContent === text, expected);
}

async function holdA(page: Page, consumer: Client, fixture: Fixture, mode: Mode): Promise<string> {
  fixture.scopes.a.values["basic-validation"].initMode = "hold";
  check(get(await consumer.command({ op: "refresh", tenant: "a" }), "success") === true, "Q08-held-A-configured");
  fixture.hold(init);
  await page.locator("#title").fill(mode === "newer-success" ? "x" : "four");
  await submit(page);
  await waitFor(() => fixture.requests.includes(init));
  await status(page, "Validating locally", "first-in-flight");
  return init;
}

async function invocations(consumer: Client, tenant: "a" | "b", expected: number): Promise<void> {
  const until = Date.now() + 2500;
  while (count(await consumer.command({ op: "report" }), "invocation", "basic-validation", tenant) !== expected) {
    check(Date.now() < until, "Q08-real-provider-invocations");
    await Bun.sleep(5);
  }
}

async function newer(page: Page, consumer: Client, fixture: Fixture, mode: "newer-success" | "newer-denied"): Promise<void> {
  const path = await holdA(page, consumer, fixture, mode);
  // B can complete independently while the older A activation is blocked.
  await page.locator("#tenant").selectOption("b");
  await page.locator("#title").fill("A long document title");
  await page.locator("#reference").fill(mode === "newer-success" ? "REF-1" : "");
  if (mode === "newer-denied") {
    await consumer.command({ op: "deny-reference", token: "b-alice" });
  }
  await submit(page);
  const expected = mode === "newer-success" ? "Valid" : denied;
  await waitStatus(page, expected);
  fixture.release(path);
  await invocations(consumer, "a", 1);
  await status(page, expected, mode);
  if (mode !== "newer-denied") await invocations(consumer, "b", 1);
}

async function olderFailure(page: Page, consumer: Client, fixture: Fixture, mode: "old-denied" | "old-load-error"): Promise<void> {
  const path = mode === "old-denied" ? referenceInit : "artifacts/reference-required/browser.js";
  if (mode === "old-denied") {
    fixture.scopes.b.values["reference-required"].initMode = "hold";
    check(get(await consumer.command({ op: "refresh", tenant: "b" }), "success") === true, "Q08-held-B-configured");
  }
  fixture.hold(path);
  await page.locator("#tenant").selectOption("b");
  await page.locator("#title").fill("A long document title");
  await page.locator("#reference").fill("REF-1");
  await submit(page);
  await waitFor(() => fixture.requests.includes(path));
  await page.locator("#tenant").selectOption("a");
  await submit(page);
  await waitStatus(page, "Valid");
  if (mode === "old-denied") await consumer.command({ op: "deny-reference", token: "b-alice" });
  else fixture.fail(path);
  fixture.release(path);
  if (mode === "old-load-error") {
    await page.locator('#lifecycle article[data-state="failed"]').getByText("Failure code: load-failed").waitFor();
  }
  await status(page, "Valid", mode);
}

async function changeBack(page: Page, field: Edit): Promise<void> {
  const input = page.locator(`#${field}`);
  if (field === "tenant" || field === "session") {
    await input.selectOption(field === "tenant" ? "b" : "bob");
    await input.selectOption(field === "tenant" ? "a" : "alice");
  } else {
    await input.fill(field === "title" ? "five" : "REF-1");
    await input.fill(field === "title" ? "four" : "");
  }
}

async function edits(page: Page, consumer: Client, fixture: Fixture, field: Edit): Promise<void> {
  const path = await holdA(page, consumer, fixture, field);
  await changeBack(page, field);
  await status(page, "", `${field}-away-and-back`);
  fixture.release(path);
  await invocations(consumer, "a", 1);
  await status(page, "", "released-after-away-and-back");
  await submit(page);
  await waitStatus(page, "Valid");
  await changeBack(page, field);
  await status(page, "", `completed-edit-${field}`);
}

async function sameForm(page: Page, consumer: Client, fixture: Fixture): Promise<void> {
  const path = await holdA(page, consumer, fixture, "same-form");
  await page.evaluate(() => {
    const node = document.getElementById("status");
    if (!(node instanceof HTMLElement)) throw new Error("Q08-status-missing");
    let results = 0;
    new MutationObserver((records) => {
      for (const record of records) if (Array.from(record.addedNodes).some((entry) => entry.textContent === "Valid")) node.dataset.results = String(++results);
    }).observe(node, { childList: true });
  });
  await submit(page);
  fixture.release(path);
  await invocations(consumer, "a", 2);
  await status(page, "Valid", "same-form-current");
  check((await page.getByRole("status").getAttribute("data-results")) === "1", "Q08-only-latest-same-form-submit-publishes");
}

async function fixtureRace(page: Page, consumer: Client, fixture: Fixture): Promise<void> {
  const path = await holdA(page, consumer, fixture, "fixture");
  await page.locator("#load-fixture").click();
  await waitStatus(page, "Document fixture loaded.");
  fixture.release(path);
  await invocations(consumer, "a", 1);
  await status(page, "Document fixture loaded.", "older-validation-does-not-overwrite-fixture");
  const document = "documents/long";
  fixture.hold(document);
  await page.locator("#load-fixture").click();
  await waitFor(() => fixture.requests.filter((key) => key === document).length === 2);
  await page.locator("#title").fill("x");
  await submit(page);
  await waitStatus(page, "Invalid");
  fixture.release(document);
  await page.waitForFunction(() => performance.getEntriesByName(`${location.origin}/documents/long`).length === 2);
  await status(page, "Invalid", "older-fixture-does-not-overwrite-validation");
  check((await page.locator("#title").inputValue()) === "x", "Q08-fixture-does-not-change-validated-input");
}

async function refreshRace(page: Page, fixture: Fixture): Promise<void> {
  const path = "metadata/browser/a";
  fixture.hold(path);
  await page.locator("#refresh").click();
  await waitFor(() => fixture.requests.filter((key) => key === path).length === 2);
  await page.locator("#title").fill("four");
  await submit(page);
  await waitStatus(page, "Valid");
  fixture.fail(path);
  fixture.release(path);
  await page.getByText(/A plan: unavailable/).waitFor();
  await status(page, "Valid", "older-refresh-does-not-overwrite-validation");
}

async function terminal(page: Page, consumer: Client, fixture: Fixture, mode: "signout" | "shutdown"): Promise<void> {
  const path = await holdA(page, consumer, fixture, mode);
  if (mode === "signout") await consumer.command({ op: "security", ready: false });
  else await page.locator("#shutdown").click();
  fixture.release(path);
  await status(page, mode === "signout" ? "Signed out." : "Shut down.", mode);
  if (mode === "signout") {
    await submit(page);
    await status(page, "Signed out.", "submit-while-signed-out");
    await consumer.command({ op: "security", ready: true });
    await waitStatus(page, "Security ready.");
    await submit(page);
    await waitStatus(page, "Valid");
  } else {
    check(await page.locator("#title").isDisabled(), "Q08-shutdown-disabled");
  }
}

async function run(mode: Mode): Promise<void> {
  const fixture = await startFixture();
  const consumer = await client("browser", fixture.origin);
  const page = consumer.page;
  check(page, "Q08-compiled-Chromium");
  page.setDefaultTimeout(2500);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    if (mode === "tenant" || mode === "session" || mode === "title" || mode === "reference") await edits(page, consumer, fixture, mode);
    else if (mode === "old-denied" || mode === "old-load-error") await olderFailure(page, consumer, fixture, mode);
    else if (mode === "same-form") await sameForm(page, consumer, fixture);
    else if (mode === "fixture") await fixtureRace(page, consumer, fixture);
    else if (mode === "refresh") await refreshRace(page, fixture);
    else if (mode === "shutdown" || mode === "signout") await terminal(page, consumer, fixture, mode);
    else await newer(page, consumer, fixture, mode);
    check(errors.length === 0, "Q08-no-page-errors");
    console.log(`Compiled Chromium validation presentation ${mode} passed.`);
  } finally {
    await consumer.command({ op: "shutdown" });
    await consumer.close();
    await fixture.stop();
  }
}

export async function validationPresentation(only?: string): Promise<void> {
  for (const mode of [
    "newer-success",
    "newer-denied",
    "old-load-error",
    "old-denied",
    "tenant",
    "session",
    "title",
    "reference",
    "same-form",
    "fixture",
    "refresh",
    "signout",
    "shutdown",
  ] satisfies Mode[]) {
    if (!only || mode === only) await run(mode);
  }
}

if (import.meta.main) await validationPresentation(process.argv[2]);
