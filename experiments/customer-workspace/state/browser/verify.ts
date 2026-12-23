import { deepStrictEqual, equal } from "node:assert/strict";
import { chromium, type Page } from "playwright-core";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const filter = (page: Page) => page.getByRole("textbox", { name: "Filter customers" });

async function command(page: Page, name: string) {
  await button(page, name).click();
  await page.waitForFunction((text) => document.querySelector("#status")?.textContent === text, name);
}

async function resources(page: Page, acquired: number, starts: number, calls: number, fenced: number, waiting = false, closed = false) {
  const readers = acquired ? 2 : 0;
  const expected = { readers, listeners: readers, acquired, active: closed ? 0 : 1, starts, calls, pending: Number(waiting), waiting, fenced };
  await page.waitForFunction((text) => document.querySelector("#resources")?.textContent === text, JSON.stringify(expected));
}

async function selected(page: Page, id: number, revision: number) {
  await page.getByText(`Ada ${id} revision ${revision}`, { exact: true }).waitFor();
  equal(await button(page, `Customer ${id}`).getAttribute("aria-pressed"), "true");
}

async function reconnect(page: Page, id: number, revision: number) {
  equal(await page.locator("output").count(), 0);
  equal(await filter(page).count(), 0);
  await command(page, "Connect");
  await selected(page, id, revision);
  equal(await filter(page).inputValue(), "");
}

async function held(page: Page, acquired: number, starts: number, calls: number, fenced: number) {
  await command(page, "Hold");
  await button(page, "Customer 1").click();
  await page.getByText("Loading", { exact: true }).waitFor();
  await resources(page, acquired, starts, calls, fenced, true);
}

async function tenants(page: Page) {
  await held(page, 2, 3, 8, 1);
  await button(page, "Customer 2").click();
  await selected(page, 2, 5);
  await command(page, "Tenant B");
  await reconnect(page, 1, 0);
  await button(page, "Customer 2").click();
  await selected(page, 2, 1);
  await command(page, "Tenant A");
  await reconnect(page, 1, 0);
  await button(page, "Customer 2").click();
  await selected(page, 2, 1);
  await command(page, "Release");
  await resources(page, 2, 5, 13, 2);
  await selected(page, 2, 1);
}

async function scenario(page: Page, session: boolean) {
  await command(page, session ? "Session" : "Feed");
  await reconnect(page, 1, 0);
  await filter(page).fill("2");
  equal(await button(page, "Customer 1").count(), 0);
  await button(page, "Customer 2").click();
  await selected(page, 2, 1);
  await resources(page, 2, 1, 2, 0);
  await command(page, "Unmount");
  await reconnect(page, 2, 1);
  await held(page, 4, 1, 4, 0);
  await button(page, "Customer 2").click();
  await selected(page, 2, 3);
  await filter(page).fill("2");
  await command(page, "Replace provider");
  await selected(page, 2, 3);
  equal(await filter(page).inputValue(), "2");
  await command(page, "Release");
  await resources(page, 4, 2, 6, 1);
  await selected(page, 2, 3);
  await command(page, "Restart");
  await resources(page, 0, 3, 6, 1);
  await reconnect(page, session ? 2 : 1, session ? 3 : 0);
  if (session) await tenants(page);
  await command(page, "Shutdown");
  await resources(page, 0, session ? 5 : 3, session ? 13 : 7, session ? 2 : 1, false, true);
  equal(await page.locator("output,input,button").count(), 0);
}

async function switchModes(page: Page) {
  for (const starts of [1, 2]) {
    await command(page, "Session");
    await resources(page, 0, starts, (starts - 1) * 2, 0);
    await reconnect(page, 1, 0);
    await button(page, "Customer 2").click();
    await selected(page, 2, 1);
  }
  await command(page, "Unmount");
  await command(page, "Feed");
  await resources(page, 0, 3, 4, 0);
  await reconnect(page, 1, 0);
  await button(page, "Customer 2").click();
  await selected(page, 2, 1);
  await command(page, "Restart");
  await resources(page, 0, 4, 6, 0);
  await reconnect(page, 1, 0);
  await command(page, "Shutdown");
  await resources(page, 0, 4, 7, 0, false, true);
  equal(await page.locator("output,input,button").count(), 0);
}

async function doubleConnect(page: Page) {
  equal(await button(page, "Connect").isDisabled(), true);
  await command(page, "Session");
  await button(page, "Connect").dblclick();
  await selected(page, 1, 0);
  await resources(page, 2, 1, 1, 0);
  equal(await button(page, "Connect").isDisabled(), true);
  equal(await button(page, "Release").isDisabled(), true);
  await command(page, "Shutdown");
  await resources(page, 0, 1, 1, 0, false, true);
  equal(await page.locator("output,input,button").count(), 0);
}

async function failedHold(page: Page) {
  await command(page, "Session");
  const failure = await button(page, "Hold").evaluate(async (node) => {
    if (!(node instanceof HTMLButtonElement) || !node.onclick) throw Error("missing Hold");
    const original = Promise.withResolvers;
    const fault = Error("hold failed");
    try {
      Promise.withResolvers = () => {
        throw fault;
      };
      await node.onclick(new PointerEvent("click"));
      return false;
    } catch (error) {
      if (error !== fault) throw error;
      return true;
    } finally {
      Promise.withResolvers = original;
    }
  });
  equal(failure, true);
  await command(page, "Hold");
  equal(await button(page, "Hold").isDisabled(), true);
  await command(page, "Shutdown");
  await resources(page, 0, 1, 0, 0, false, true);
}

async function heldShutdown(page: Page) {
  await command(page, "Session");
  await reconnect(page, 1, 0);
  await command(page, "Hold");
  await button(page, "Customer 2").click();
  await resources(page, 2, 1, 2, 0, true);
  await command(page, "Shutdown");
  await resources(page, 0, 1, 2, 1, false, true);
  equal(await page.locator("output,input,button").count(), 0);
  const mutations = await page.locator("#resources").evaluate(async (report) => {
    let count = 0;
    const observer = new MutationObserver((records) => {
      count += records.length;
    });
    observer.observe(report, { childList: true, characterData: true, subtree: true });
    await new Promise<number>((resolve) => requestAnimationFrame(resolve));
    await new Promise<number>((resolve) => requestAnimationFrame(resolve));
    observer.disconnect();
    return count;
  });
  equal(mutations, 0);
}

const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
try {
  for (const test of ["feed", "session + tenant ABA", "mode switches", "held shutdown", "double Connect", "failed Hold"]) {
    const page = await browser.newPage({ serviceWorkers: "block" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.setDefaultTimeout(3000);
    await page.route("**/*", (route) => route.abort());
    await page.addScriptTag({ path: "client.js", type: "module" });
    if (test === "held shutdown") await heldShutdown(page);
    else if (test === "double Connect") await doubleConnect(page);
    else if (test === "failed Hold") await failedHold(page);
    else if (test === "mode switches") await switchModes(page);
    else await scenario(page, test !== "feed");
    await page.close();
    deepStrictEqual(errors, []);
    console.log("Chromium", browser.version(), test, "passed");
  }
} finally {
  await browser.close();
}
