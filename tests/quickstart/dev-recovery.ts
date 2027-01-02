import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import type { launchEditor } from "../../examples/host-plugin-quickstart/dev/run.js";
import { until } from "../../packages/dev/test/harness.js";
import { observeDebugger } from "./dev-debugger.js";
import { assertNoDeadline, traceList, tracePorts } from "./dev-trace.js";

type App = Awaited<ReturnType<typeof launchEditor>>;
type PausedControl = "cancel" | "role" | "disconnect";
type Control = PausedControl | "replace";
const title = "Paused Discard Me";
const first = "a note for tomorrow";
const action = (page: Page) => page.getByRole("button", { name: "Convert to title case" });
const input = (page: Page) => page.getByLabel("Document title");
const role = (page: Page) => page.getByLabel("Local example role");
const cancel = (page: Page) => page.getByRole("button", { name: "Cancel title action" });
const frames = (page: Page) => page.locator("iframe[data-build]");
const output = (page: Page, text: string | RegExp) => page.locator("#action-result").getByText(text, { exact: true }).waitFor();
const issue = {
  cancel: /Action cancelled/,
  role: /interrupted by the local role change/,
  replace: /The action frame changed/,
  disconnect: /Dev producer disconnected/,
};

async function open(page: Page, app: App) {
  await tracePorts(page);
  await page.goto(app.url);
  await page.getByText("Title action discovery complete.", { exact: true }).waitFor();
  await page.getByText("Title actions", { exact: true }).click();
  await cancel(page).waitFor({ state: "hidden" });
  await action(page).press("Enter");
  await output(page, first);
  await assertNoDeadline(page);
}

async function interrupt(page: Page, app: App, control: PausedControl) {
  await cancel(page).waitFor({ state: "visible" });
  await action(page).evaluate((button: HTMLButtonElement) => button.click());
  assert.deepEqual(await traceList(page, "invokes"), ["A note for tomorrow", title]);
  if (control === "cancel") await cancel(page).press("Enter");
  else if (control === "role") await role(page).selectOption("local-reader");
  else await app.producer.close();
  await output(page, issue[control]);
  await cancel(page).waitFor({ state: "hidden" });
  if (control === "cancel") assert(await action(page).evaluate((element) => document.activeElement === element));
}

async function pauseAndInterrupt(page: Page, app: App, source: string, control: PausedControl) {
  const frame = page.frames().find((frame) => frame.parentFrame());
  const digest = await frames(page).getAttribute("data-build");
  assert(frame && digest);
  const cdp = await page.context().newCDPSession(frame);
  try {
    const debug = await observeDebugger(cdp);
    const point = await debug.arm(source, 'return result.length > 200 ? "" : result;', digest, title, () => interrupt(page, app, control));
    try {
      await input(page).fill(title);
      await action(page).press("Enter");
      const proof = await point.proof;
      await page.locator(`iframe[data-build="${digest}"]`).waitFor({ state: "detached" });
      await output(page, issue[control]);
      const replies = await traceList(page, "replies");
      assert.deepEqual(replies, [first, title.toLowerCase()], "The resumed frame replied, but the result must not reach the UI");
      console.log(JSON.stringify({ control, proof, discardedLateReply: replies[1] }));
    } finally {
      await point.close().catch(() => undefined);
    }
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

function holdProvider(source: string) {
  // Keep the frame runnable while a real invocation is pending: Chromium may
  // schedule a replacement frame in the same renderer as the current one.
  return `${source.replace("export const factory", "const originalFactory")}
export const factory = {
  activate(context) {
    const { providers } = context;
    return originalFactory.activate({ ...context, providers: {
      register(capability, provider) {
        return providers.register(capability, {
          async invoke(value, request) {
            if (value === ${JSON.stringify(title)}) {
              console.log("holding replacement witness");
              await new Promise(() => {});
            }
            return provider.invoke(value, request);
          },
        });
      },
    } });
  },
};
`;
}

async function startHolding(page: Page) {
  const started = page.waitForEvent("console", { predicate: (event) => event.text() === "holding replacement witness" });
  await input(page).fill(title);
  await action(page).press("Enter");
  await started;
  await cancel(page).waitFor();
}

async function leavePending(browser: Browser, app: App) {
  const page = await browser.newPage();
  page.setDefaultTimeout(7500);
  try {
    await open(page, app);
    await startHolding(page);
    const frame = page.frames().find((frame) => frame.parentFrame());
    assert(frame);
    await page.goto("about:blank");
    assert(frame.isDetached());
    await page.goBack();
    await page.getByText("Title action discovery complete.", { exact: true }).waitFor();
    assert.equal(await frames(page).count(), 0);
    assert.deepEqual(await traceList(page, "invokes"), []);
    console.log(JSON.stringify({ control: "pagehide", pendingFrameDetached: true, replayed: false }));
  } finally {
    await page.close();
  }
}

async function replacePending(page: Page, path: string, source: string) {
  const digest = await frames(page).getAttribute("data-build");
  assert(digest);
  await startHolding(page);
  await writeFile(path, source);
  await output(page, issue.replace);
  await page.locator(`iframe[data-build="${digest}"]`).waitFor({ state: "detached" });
  assert.deepEqual(await traceList(page, "replies"), [first]);
  console.log(JSON.stringify({ control: "replace", pendingProviderRetired: digest, selected: await frames(page).getAttribute("data-build") }));
}

async function cursor(app: App) {
  const response = await fetch(`${app.producer.origin}/catalog`, { signal: AbortSignal.timeout(3000) });
  assert(response.ok);
  const catalog: unknown = await response.json();
  assert(catalog && typeof catalog === "object" && "cursor" in catalog && typeof catalog.cursor === "number");
  return catalog.cursor;
}

async function recover(page: Page, app: App, control: Control, requests: readonly string[]) {
  const count = requests.length;
  assert.equal(await input(page).inputValue(), title);
  if (control === "role") await role(page).selectOption("local-editor");
  const expectedFrames = control === "replace" ? 1 : 0;
  const closed = JSON.parse((await page.locator("html").getAttribute("data-ports")) ?? "{}");
  assert.deepEqual(closed, { opened: 1 + expectedFrames, closed: 1, listeningAtClose: 0 });
  if (control !== "disconnect") {
    // Let the real watch loop poll again after cancellation or restoration.
    await page.waitForResponse((response) => response.url().startsWith(`${app.producer.origin}/changes?`));
  }
  assert.equal(await frames(page).count(), expectedFrames);
  assert.equal(requests.length, control === "replace" ? 2 : 1);
  assert.deepEqual(await traceList(page, "invokes"), ["A note for tomorrow", title]);
  await output(page, issue[control]);
  if (control === "disconnect") {
    await action(page).press("Enter");
    await output(page, issue[control]);
    assert.equal(requests.length, count);
    return;
  }
  await input(page).fill("Explicit Recovery");
  await action(page).press("Enter");
  await output(page, "explicit recovery");
  assert.deepEqual(await traceList(page, "invokes"), ["A note for tomorrow", title, "Explicit Recovery"]);
  assert.equal(requests.length, count + (control === "replace" ? 0 : 1));
}

export async function verifyRecovery(browser: Browser, app: App) {
  const author = join(app.scratch, "author/title-case");
  const controls: readonly Control[] = ["cancel", "role", "replace", "disconnect"];
  for (const control of controls) {
    const path = join(author, control === "replace" ? "handler.ts" : "convertTitle.ts");
    const source = await readFile(path, "utf8");
    if (control === "replace") {
      const observed = await cursor(app);
      await writeFile(path, holdProvider(source));
      await until(async () => (await cursor(app)) > observed);
      await leavePending(browser, app);
    }
    const page = await browser.newPage();
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().startsWith(`${app.producer.origin}/artifacts/`)) requests.push(request.url());
    });
    page.setDefaultTimeout(7500);
    try {
      await open(page, app);
      if (control === "replace") await replacePending(page, path, source);
      else await pauseAndInterrupt(page, app, source, control);
      await recover(page, app, control, requests);
    } finally {
      await page.close();
    }
  }
}
