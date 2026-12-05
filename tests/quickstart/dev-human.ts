import assert from "node:assert/strict";
import { access, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { chromium, type Page } from "playwright-core";
import { observeDebugger } from "./dev-debugger.js";
import { assertNoDeadline, traceList, tracePorts } from "./dev-trace.js";

const simulatedIdle = 61 * 60_000;
const inspection = 126_000;
const title = "My First Post";
const action = (page: Page) => page.getByRole("button", { name: "Convert to title case" });
const result = (page: Page, text: string, timeout = 7500) => page.locator("#action-result").getByText(text, { exact: true }).waitFor({ timeout });

async function startup(stdout: ReadableStream<Uint8Array>) {
  const reader = stdout.getReader();
  const deadline = Promise.withResolvers<never>();
  const watchdog = setTimeout(() => deadline.reject(new Error("Launcher did not report startup")), 12_000);
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.split("\n").length < 4) {
      const { done, value } = await Promise.race([reader.read(), deadline.promise]);
      assert(!done, "Launcher exited before reporting its origins and edit path");
      text += decoder.decode(value, { stream: true });
      assert(text.length <= 32_768);
    }
    const [, url, producer, path] = /^Title editor: (.+)\nDevhost: (.+)\nEdit: (.+)\n/.exec(text) ?? [];
    assert(url && producer && path);
    console.log(text.trimEnd());
    return { url, producer, path };
  } finally {
    clearTimeout(watchdog);
    reader.releaseLock();
  }
}

async function inspect(page: Page, source: string, digest: string) {
  const frame = page.frames().find((frame) => frame.parentFrame());
  assert(frame);
  const cdp = await page.context().newCDPSession(frame);
  try {
    const debug = await observeDebugger(cdp);
    const point = await debug.arm(source, "return isTitleOutput(result) ? result : invalidInput;", digest, title, async () => {
      const start = performance.now();
      await Bun.sleep(inspection);
      assert(performance.now() - start > 125_000);
      await result(page, "Running title action. If paused in DevTools, inspect and resume.");
      await page.getByRole("button", { name: "Cancel title action" }).waitFor();
      assert.deepEqual(await traceList(page, "replies"), [title]);
      console.log(JSON.stringify({ literalPausedMs: performance.now() - start }));
    });
    try {
      await action(page).press("Enter");
      const [proof] = await Promise.all([point.proof, result(page, "my first post", inspection + 7500)]);
      assert.deepEqual(await traceList(page, "invokes"), [title, title]);
      assert.deepEqual(await traceList(page, "replies"), [title, "my first post"]);
      await page.getByRole("button", { name: "Cancel title action" }).waitFor({ state: "hidden" });
      console.log(JSON.stringify({ proof, result: "my first post" }));
    } finally {
      await point.close();
    }
  } finally {
    await cdp.detach();
  }
}

async function exercise(page: Page, { url, path, producer }: Awaited<ReturnType<typeof startup>>) {
  await tracePorts(page);
  await page.clock.install();
  await page.goto(url);
  await page.getByText("Title action discovery complete.", { exact: true }).waitFor();
  await page.getByText("Title actions", { exact: true }).click();
  const input = page.getByLabel("Document title");
  await input.fill(title);
  await action(page).press("Enter");
  await result(page, title);
  const frame = page.locator("iframe[data-build]");
  const first = await frame.getAttribute("data-build");
  assert(first);
  await assertNoDeadline(page);
  const original = await readFile(path, "utf8");
  const edited = original.replace("initial.toUpperCase()", "initial.toLowerCase()");
  assert.notEqual(edited, original);
  await input.focus();
  await writeFile(path, edited);
  await page.locator(`iframe[data-build="${first}"]`).waitFor({ state: "detached" });
  const digest = await frame.getAttribute("data-build");
  assert(digest && digest !== first);
  const start = await page.evaluate(() => Date.now());
  const fed = page.waitForResponse((response) => response.url().startsWith(`${producer}/changes?`) && response.ok());
  await page.clock.fastForward(simulatedIdle);
  await fed;
  const advanced = (await page.evaluate(() => Date.now())) - start;
  assert(advanced >= simulatedIdle);
  assert.equal(await input.inputValue(), title);
  assert(await input.evaluate((element) => document.activeElement === element));
  assert.equal(await frame.getAttribute("data-build"), digest);
  console.log(JSON.stringify({ simulatedIdleMs: advanced, watchPollCompleted: true, first, digest }));
  await inspect(page, edited, digest);
}

const child = Bun.spawn([process.execPath, "examples/host-plugin-quickstart/dev/run.ts"], { stdout: "pipe", stderr: "inherit" });
let editor: Awaited<ReturnType<typeof startup>> | undefined;
try {
  editor = await startup(child.stdout);
  const browser = await chromium.launch({ executablePath: process.env.PYLONS_CHROMIUM ?? "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    console.log(`Bun ${Bun.version}; Chromium ${browser.version()}`);
    const page = await browser.newPage();
    page.setDefaultTimeout(7500);
    await exercise(page, editor);
  } finally {
    await browser.close();
  }
} finally {
  if (child.exitCode === null) child.kill("SIGINT");
  assert.equal(await child.exited, 0);
  if (editor) {
    await assert.rejects(access(dirname(dirname(dirname(editor.path)))));
    await assert.rejects(fetch(`${editor.producer}/catalog`, { signal: AbortSignal.timeout(1000) }));
    console.log("SIGINT: scratch removed and producer unreachable");
  }
}
