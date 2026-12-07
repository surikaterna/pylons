import { chromium, type Page } from "playwright-core";
import { startFixture } from "../apps/fixture-server/main.js";
import { check, get, list, snapshots, waitFor } from "./demo-assert.js";

type Fixture = Awaited<ReturnType<typeof startFixture>>;
type Mode = "A1" | "recovery" | "A2" | "signout" | "shutdown" | "command-shutdown";
const aPlan = "**/metadata/browser/a";
const bPlan = "**/metadata/browser/b";

async function command(page: Page, input: Record<string, unknown>): Promise<unknown> {
  return page.evaluate((input) => {
    const host: unknown = Reflect.get(globalThis, "__demoHost");
    if (!host || typeof host !== "object") throw new Error("demo-host-missing");
    const run: unknown = Reflect.get(host, "command");
    if (typeof run !== "function") throw new Error("demo-command-missing");
    return run.call(host, input);
  }, input);
}

function revision(report: unknown, scope: string) {
  return get(get(snapshots(report, scope)[0], "generation"), "desiredRevision");
}

async function holdResponses(page: Page, url: string, count: number) {
  const gates = Array.from({ length: count }, () => ({
    entered: false,
    release: Promise.withResolvers<void>(),
    delivered: false,
  }));
  let requests = 0;
  await page.route(url, async (route) => {
    const gate = gates[requests++];
    if (!gate) return route.continue();
    const response = await route.fetch();
    gate.entered = true;
    await gate.release.promise;
    await route.fulfill({ response });
    gate.delivered = true;
  });
  return gates;
}

async function status(page: Page, text: string) {
  await page.waitForFunction((text) => document.getElementById("status")?.textContent === text, text, { timeout: 2500 });
}

async function validateForm(page: Page) {
  await page.locator("#title").fill("four");
  await page.getByRole("button", { name: "Validate locally" }).click();
  await status(page, "Valid");
}

async function superseded(page: Page, fixture: Fixture) {
  const [initial, middle] = await holdResponses(page, aPlan, 2);
  const [other] = await holdResponses(page, bPlan, 1);
  check(initial && middle && other, "startup-holds-installed");
  await page.goto(new URL("browser", fixture.origin).href);
  await waitFor(() => initial.entered && other.entered);
  fixture.scopes.a.revision = "middle";
  await page.locator("#refresh").click();
  await waitFor(() => middle.entered);
  fixture.scopes.a.revision = "newest";
  await page.locator("#refresh").click();
  await page.getByText("newest", { exact: true }).waitFor({ state: "attached" });
  check(get(await command(page, { op: "report" }), "security") === false, "A1-awaits-both-tenants");
  check(!(await page.locator("#status").textContent())?.includes("ready"), "A1-no-provisional-ready-status");
  other.release.resolve();
  await waitFor(() => other.delivered);
  initial.release.resolve();
  middle.release.resolve();
  await waitFor(() => initial.delivered && middle.delivered);
  await page.waitForFunction(() => performance.getEntriesByName(`${location.origin}/metadata/browser/a`).length === 3);
  await status(page, "Metadata ready; providers remain lazy.");
  await validateForm(page);
  const report = await command(page, { op: "report" });
  check(revision(report, "a") === "newest" && revision(report, "b") === "r1", "A1-only-latest-own-scope");
  check(
    list(get(report, "sourceOutcomes")).filter((entry) => get(entry, "scope") === "a" && get(entry, "operation") === "plan").length === 1,
    "A1-stale-responses-not-accepted",
  );
}

async function recovery(page: Page, fixture: Fixture) {
  fixture.fail("metadata/browser/a");
  await page.goto(new URL("browser", fixture.origin).href);
  await status(page, "Infrastructure failed.");
  fixture.recover("metadata/browser/a");
  fixture.scopes.a.revision = "recovered";
  await page.locator("#refresh").click();
  await status(page, "Metadata ready; providers remain lazy.");
  check(!fixture.requests.some((path) => path.startsWith("artifacts/")), "A1-recovery-remains-lazy");
  await validateForm(page);
  const report = await command(page, { op: "report" });
  check(revision(report, "a") === "recovered" && revision(report, "b") === "r1", "A1-recovery-keeps-other-tenant");
}

async function revoke(page: Page) {
  return page.evaluate(async () => {
    const host: unknown = Reflect.get(globalThis, "__demoHost");
    if (!host || typeof host !== "object") throw new Error("demo-host-missing");
    const scoped: unknown = Reflect.get(host, "scoped");
    const encapsulated = Object.isFrozen(host) && Object.getPrototypeOf(host) === Object.prototype && Reflect.ownKeys(host).join() === "command";
    if (typeof scoped === "function") {
      // Exercise the precise legacy bypass on the frozen bundle before checking the new surface.
      const runtime: unknown = scoped.call(host, "a");
      if (!runtime || typeof runtime !== "object") throw new Error("demo-scoped-runtime-missing");
      const revoke: unknown = Reflect.get(runtime, "revoke");
      if (typeof revoke !== "function") throw new Error("demo-runtime-revoke-missing");
      return { result: await revoke.call(runtime), encapsulated };
    }
    const command: unknown = Reflect.get(host, "command");
    if (typeof command !== "function") throw new Error("demo-command-missing");
    return { result: await command.call(host, { op: "revoke", tenant: "a" }), encapsulated };
  });
}

async function terminalView(page: Page) {
  const live = page.getByRole("status");
  check((await live.textContent()) === "Shut down.", "A4-live-terminal-status");
  check((await live.getAttribute("aria-live")) === "polite", "A4-accessible-terminal-status");
  check((await page.locator("main :is(button, input, select):visible").count()) === 9, "A4-controls-remain-present");
  check((await page.locator("main :is(button, input, select):enabled").count()) === 0, "A4-all-controls-disabled");
  check((await page.locator("main summary").count()) === 0, "A4-no-stale-lifecycle-controls");
}

async function commandShutdown(page: Page, fixture: Fixture) {
  const [initial, refresh] = await holdResponses(page, aPlan, 2);
  check(initial && refresh, "A4-holds-installed");
  await page.goto(new URL("browser", fixture.origin).href);
  await waitFor(() => initial.entered);
  await page.locator("#refresh").click();
  await waitFor(() => refresh.entered);
  await status(page, "Loading metadata");
  const stopped = await command(page, { op: "shutdown" });
  check(!initial.delivered && !refresh.delivered, "A4-shutdown-does-not-wait-for-held-responses");
  await terminalView(page);
  initial.release.resolve();
  refresh.release.resolve();
  await waitFor(() => initial.delivered && refresh.delivered);
  await page.waitForFunction(() => performance.getEntriesByName(`${location.origin}/metadata/browser/a`).length === 2);
  await terminalView(page);
  const report = await command(page, { op: "report" });
  const repeated = await command(page, { op: "shutdown" });
  check(get(report, "closing") === true && get(report, "security") === false, "A4-host-stays-closed");
  check(snapshots(report, "a").length === 0, "A4-late-reads-cannot-reapply");
  check(get(report, "rootsOwned") === get(report, "rootsCleaned") && get(report, "timers") === 0, "A4-owned-cleanup");
  check(JSON.stringify(stopped) === JSON.stringify(repeated), "A4-repeated-shutdown-is-idempotent");
  await terminalView(page);
}

async function withdrawn(page: Page, fixture: Fixture, mode: "A2" | "signout" | "shutdown") {
  const [initial] = await holdResponses(page, aPlan, 1);
  check(initial, "withdraw-hold-installed");
  await page.goto(new URL("browser", fixture.origin).href);
  await waitFor(() => initial.entered);
  await waitFor(() => fixture.trace.some(({ path, status }) => path === "catalog/browser/b" && status === 200));
  const removed = mode === "A2" ? await revoke(page) : undefined;
  if (mode === "signout") await command(page, { op: "security", ready: false });
  if (mode === "shutdown") {
    await page.locator("#shutdown").click();
    await terminalView(page);
  }
  initial.release.resolve();
  await waitFor(() => initial.delivered);
  // Wait for the browser to consume the non-cooperative response before reading its host state.
  await page.waitForFunction(() => performance.getEntriesByName(`${location.origin}/metadata/browser/a`).length === 1);
  const report = await command(page, { op: "report" });
  check(snapshots(report, "a").length === 0, "A2-late-read-cannot-reapply");
  check(get(report, "security") === false, "withdraw-no-late-security-ready");
  check(!(await page.locator("#status").textContent())?.includes("Metadata ready"), "withdraw-no-late-ready-status");
  if (removed) {
    check(get(removed.result, "success") === true, "A2-owned-browser-revoke-succeeds");
    check(removed.encapsulated, "A2-no-reflectable-runtime-or-policy");
    check(get(await command(page, { op: "refresh", tenant: "a" }), "success") === false, "A2-tenant-remains-revoked");
    check(get(await command(page, { op: "refresh", tenant: "b" }), "success") === true, "A2-other-tenant-can-refresh");
  }
  if (mode === "signout") {
    await status(page, "Signed out.");
    check(get(await command(page, { op: "refresh", tenant: "a" }), "success") === false, "signout-does-not-reopen-metadata");
    check(get(await command(page, { op: "security", ready: true }), "success") === false, "signout-cannot-force-unfinished-startup");
    await status(page, "Loading metadata");
    check(get(await command(page, { op: "refresh", tenant: "a" }), "success") === true, "explicit-recovery-opens-new-acquisition");
    check(get(await command(page, { op: "report" }), "security") === false, "signout-fenced-other-tenants-receipt");
    await page.locator("#tenant").selectOption("b");
    await page.locator("#refresh").click();
    await status(page, "Metadata ready; providers remain lazy.");
  }
  if (mode === "shutdown") await terminalView(page);
}

export async function runStartupRegressions(only?: string): Promise<void> {
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
  try {
    for (const mode of ["A1", "recovery", "A2", "signout", "shutdown", "command-shutdown"] satisfies Mode[]) {
      if (!only || only === mode) await runCase(browser, mode);
    }
  } finally {
    await browser.close();
  }
}

async function runCase(browser: Awaited<ReturnType<typeof chromium.launch>>, mode: Mode) {
  const fixture = await startFixture();
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(2500);
  try {
    await page.addInitScript(() => {
      const fetchNative = globalThis.fetch.bind(globalThis);
      Reflect.set(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => fetchNative(input, { ...init, signal: null }));
    });
    if (mode === "A1") await superseded(page, fixture);
    else if (mode === "recovery") await recovery(page, fixture);
    else if (mode === "command-shutdown") await commandShutdown(page, fixture);
    else await withdrawn(page, fixture, mode);
    check(errors.length === 0, "startup-no-browser-errors");
    await command(page, { op: "shutdown" });
    console.log(`Compiled Chromium startup ${mode} passed.`);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.close();
    await fixture.stop();
  }
}

if (import.meta.main) await runStartupRegressions(process.argv[2]);
