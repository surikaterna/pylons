import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, CDPSession, Page } from "playwright-core";
import { bridgeBudget, grantDuration, inspectionBudget } from "../../examples/host-plugin-quickstart/dev/debug-session.js";
import type { launchEditor } from "../../examples/host-plugin-quickstart/dev/run.js";
import { observeDebugger } from "./dev-debugger.js";

type Control = "expired" | "bridge" | "frame" | "revoked";
const title = "Paused Discard Me";
const action = (page: Page) => page.getByRole("button", { name: "Convert to title case" });
const input = (page: Page) => page.getByLabel("Document title");
const role = (page: Page) => page.getByLabel("Local example role");
const renewal = (page: Page) => page.getByRole("button", { name: "Start new dev session" });
const frames = (page: Page) => page.locator("iframe[data-build]");
const output = (page: Page, text: string | RegExp) => page.locator("#action-result").getByText(text, { exact: true }).waitFor();

async function instrument(page: Page, control: Control) {
  await page.addInitScript(
    ({ bridge, grant, core, shorten }) => {
      const data = () => document.documentElement.dataset;
      if (window !== window.top) {
        window.setTimeout = new Proxy(window.setTimeout, {
          apply(target, receiver: unknown, args: unknown[]) {
            if (args[1] === core) data().coreDeadline = String(core);
            return Reflect.apply(target, receiver, args);
          },
        });
        return;
      }
      const now = Date.now.bind(Date);
      window.addEventListener(
        "qa-expire",
        () => {
          Date.now = () => now() + grant;
          window.dispatchEvent(new Event("focus"));
        },
        { once: true },
      );
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      if (shorten) AbortSignal.timeout = (duration) => timeout(duration === bridge ? 1000 : duration);
      const Native = MessageChannel;
      globalThis.MessageChannel = class extends Native {
        constructor() {
          super();
          const send = this.port1.postMessage.bind(this.port1);
          this.port1.postMessage = (command, transfer) => {
            if (command.kind === "invoke") data().invokes = String(Number(data().invokes ?? 0) + 1);
            if (command.kind === "prepare") data().grant = String(command.data.expiresAt);
            return Array.isArray(transfer) ? send(command, transfer) : send(command, transfer);
          };
          this.port1.addEventListener("message", ({ data: reply }) => {
            if (reply.kind === "timeout") data().lastReply = reply.kind;
            if (reply.kind === "invoked" && reply.outcome.success) data().lastReply = reply.outcome.data;
          });
        }
      };
    },
    { bridge: bridgeBudget, grant: grantDuration, core: inspectionBudget, shorten: control === "bridge" },
  );
}

async function inspect(page: Page, cdp: CDPSession, frameId: string, control: Control) {
  if (control === "frame") {
    const evaluation = await cdp.send("Debugger.evaluateOnCallFrame", {
      callFrameId: frameId,
      expression: `if (document.documentElement.dataset.coreDeadline !== "${inspectionBudget}") throw Error("Missing Core invocation timer");
        Date.now = () => ${Date.now() + inspectionBudget + 1000}`,
    });
    assert(!evaluation.exceptionDetails);
    return;
  }
  if (control === "expired") await page.evaluate(() => window.dispatchEvent(new Event("qa-expire")));
  if (control === "revoked") await role(page).selectOption("local-reader");
  await output(page, issue(control));
  assert.equal(await frames(page).count(), 1, "The old frame should still be attached when we resume it");
}

function issue(control: Control) {
  if (control === "expired") return /Dev grant expired.*Start new dev session.*re-arm/;
  if (control === "revoked") return /interrupted by the local role change.*does not renew/;
  return /Debug inspection timed out.*re-arm/;
}

async function pauseAndInterrupt(page: Page, source: string, control: Control) {
  const frame = page.frames().find((frame) => frame.parentFrame());
  const digest = await frames(page).getAttribute("data-build");
  assert(frame && digest);
  const cdp = await page.context().newCDPSession(frame);
  try {
    const debug = await observeDebugger(cdp);
    const point = await debug.arm(source, "return isTitleOutput(result) ? result : invalidInput;", digest, title, (id) => inspect(page, cdp, id, control));
    try {
      await input(page).fill(title);
      await action(page).press("Enter");
      const [proof] = await Promise.all([point.proof, output(page, issue(control))]);
      console.log(JSON.stringify({ control, proof }));
    } finally {
      // The timeout path may already have disposed the debugging target.
      await point.close().catch(() => undefined);
    }
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

async function recover(page: Page, control: Control) {
  const html = page.locator("html");
  const grant = await html.getAttribute("data-grant");
  assert(grant);
  await frames(page).waitFor({ state: "detached" });
  assert.equal(await input(page).inputValue(), title);
  assert.equal(await html.getAttribute("data-invokes"), "2");
  assert.equal(await html.getAttribute("data-last-reply"), control === "frame" ? "timeout" : title.toLowerCase());
  await output(page, issue(control));
  if (control === "expired") {
    await role(page).selectOption("local-reader");
    await role(page).selectOption("local-editor");
    await action(page).press("Enter");
    await output(page, issue(control));
    await renewal(page).click();
  } else if (control === "revoked") await role(page).selectOption("local-editor");
  assert.equal(await frames(page).count(), 0);
  assert.equal(await html.getAttribute("data-invokes"), "2", "No interrupted click may be replayed");
  await input(page).fill("Explicit Recovery");
  await action(page).press("Enter");
  await output(page, "explicit recovery");
  assert.equal(await html.getAttribute("data-invokes"), "3");
  const current = await html.getAttribute("data-grant");
  if (control === "expired") assert(Number(current) >= Number(grant) + grantDuration);
  else assert.equal(current, grant);
}

async function rearm(page: Page, source: string) {
  const frame = page.frames().find((frame) => frame.parentFrame());
  const digest = await frames(page).getAttribute("data-build");
  assert(frame && digest);
  const cdp = await page.context().newCDPSession(frame);
  const text = "Rearmed After Recovery";
  try {
    const debug = await observeDebugger(cdp);
    const point = await debug.arm(source, "return isTitleOutput(result) ? result : invalidInput;", digest, text);
    try {
      await input(page).fill(text);
      await action(page).press("Enter");
      await Promise.all([point.proof, output(page, text.toLowerCase())]);
    } finally {
      await point.close();
    }
  } finally {
    await cdp.detach();
  }
}

export async function verifyRecovery(browser: Browser, app: Awaited<ReturnType<typeof launchEditor>>) {
  const source = await readFile(join(app.scratch, "author/title-case/handler.ts"), "utf8");
  for (const control of ["expired", "bridge", "frame", "revoked"] as const) {
    const page = await browser.newPage();
    page.setDefaultTimeout(7500);
    try {
      await instrument(page, control);
      await page.goto(app.url);
      await page.getByText("Title action discovery complete.", { exact: true }).waitFor();
      await page.getByText("Title actions", { exact: true }).click();
      await action(page).press("Enter");
      await output(page, "a note for tomorrow");
      await pauseAndInterrupt(page, source, control);
      await recover(page, control);
      if (control === "frame" || control === "expired") await rearm(page, source);
    } finally {
      await page.close();
    }
  }
}
