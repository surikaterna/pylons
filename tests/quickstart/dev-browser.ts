import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { launchEditor } from "../../examples/host-plugin-quickstart/dev/run.js";
import { until } from "../../packages/dev/test/harness.js";
import { observeDebugger } from "./dev-debugger.js";
import { verifyRecovery } from "./dev-recovery.js";

const name = "@pylons-demo/title-case";
const handler = "author/title-case/handler.ts";
const title = "My First Post";
const output = "my first post";
type Build = { id: string; url: string; bytes: number };
type Catalog = { cursor: number; plugins: { name: string; attempts: number; build?: Build }[] };
type App = Awaited<ReturnType<typeof launchEditor>>;

async function catalog(app: App): Promise<Catalog> {
  const response = await fetch(`${app.producer.origin}/catalog`, { signal: AbortSignal.timeout(3000) });
  assert.equal(response.status, 200);
  return response.json();
}

function slot(current: Catalog) {
  const row = current.plugins.find((plugin) => plugin.name === name);
  assert(row?.build);
  return { attempts: row.attempts, build: row.build };
}

function diagnostics(page: Page, code: string, id: string) {
  return page.getByText(`Dev · ${code} · ${name} · ${id}`, { exact: true });
}

function result(page: Page, text: string | RegExp) {
  return page.locator("#action-result").getByText(text, { exact: true }).waitFor();
}

function action(page: Page) {
  return page.getByRole("button", { name: "Convert to title case" });
}

async function publication(app: App, cursor: number) {
  await until(async () => (await catalog(app)).cursor === cursor);
  return catalog(app);
}

async function tracePorts(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const root = document.documentElement;
    const counts = { opened: 0, closed: 0, listeningAtClose: 0 };
    const deadlines: number[] = [];
    const report = () => {
      (root ?? document.documentElement).dataset.ports = JSON.stringify(counts);
    };
    const Native = MessageChannel;
    globalThis.MessageChannel = class extends Native {
      constructor() {
        super();
        counts.opened++;
        const send = this.port1.postMessage.bind(this.port1);
        this.port1.postMessage = (command, transfer) => {
          if (command.kind === "prepare") {
            deadlines.push(command.data.expiresAt);
            (root ?? document.documentElement).dataset.deadlines = JSON.stringify(deadlines);
          }
          return Array.isArray(transfer) ? send(command, transfer) : send(command, transfer);
        };
        const close = this.port1.close.bind(this.port1);
        this.port1.close = () => {
          counts.closed++;
          if (this.port1.onmessage !== null) counts.listeningAtClose++;
          report();
          close();
        };
        report();
      }
    };
  });
}

async function witness(page: Page, base: string) {
  let navigations = 0;
  let attached = 0;
  let detached = 0;
  const artifacts: string[] = [];
  const errors: string[] = [];
  const logs: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => logs.push(message.text()));
  page.on("frameattached", () => {
    attached++;
  });
  page.on("framedetached", () => {
    detached++;
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations++;
  });
  page.on("request", (request) => {
    if (request.url().startsWith(`${base}/artifacts/`)) artifacts.push(new URL(request.url()).pathname);
  });
  await tracePorts(page);
  const ports = () => page.locator("html").getAttribute("data-ports");
  return { artifacts, errors, logs, lifecycle: () => ({ navigations, attached, detached }), ports };
}

async function cold(page: Page, url: string, trace: Awaited<ReturnType<typeof witness>>) {
  await page.goto(url);
  await page.getByText("Title action discovery complete.", { exact: true }).waitFor();
  await page.getByText("Title actions", { exact: true }).click();
  await page.getByLabel("Document title").fill(title);
  const role = page.getByLabel("Local example role");
  assert.deepEqual(trace.artifacts, []);
  assert.equal(trace.lifecycle().attached, 0);
  await role.selectOption("local-reader");
  await action(page).click();
  await result(page, /Action denied/);
  assert.deepEqual(trace.artifacts, []);
  assert.equal(trace.lifecycle().attached, 0);
  await role.selectOption("local-editor");
  await action(page).click();
  await result(page, title);
  assert.equal(trace.lifecycle().attached, 1);
}

async function broken(page: Page, app: App, initial: Catalog) {
  await writeFile(join(app.scratch, handler), "export function broken( {\n");
  await until(async () => slot(await catalog(app)).attempts === slot(initial).attempts + 1);
  assert.deepEqual(slot(await catalog(app)).build, slot(initial).build);
  assert.equal((await catalog(app)).cursor, initial.cursor);
  await runTitle(page, "Broken Save Witness", "Broken Save Witness");
}

async function runTitle(page: Page, input: string, expected: string) {
  await page.getByLabel("Document title").fill(input);
  await action(page).click();
  await result(page, expected);
}

async function editAndDebug(page: Page, app: App, initial: Catalog, source: string) {
  const input = page.getByLabel("Document title");
  await input.focus();
  await input.evaluate((element) => {
    element.dataset.retained = "original";
  });
  await writeFile(join(app.scratch, handler), source);
  const updated = await publication(app, 1);
  const build = slot(updated).build;
  await diagnostics(page, "selected", build.id).waitFor({ state: "attached" });
  await diagnostics(page, "retired", slot(initial).build.id).waitFor({ state: "attached" });
  assert.deepEqual(
    updated.plugins.filter((plugin) => plugin.name !== name),
    initial.plugins.filter((plugin) => plugin.name !== name),
  );
  assert.equal(await input.inputValue(), "Broken Save Witness");
  assert.equal(await input.getAttribute("data-retained"), "original");
  assert(await input.evaluate((element) => document.activeElement === element));
  await result(page, "Broken Save Witness");
  await input.fill(title);
  const frame = page.frames().find((frame) => frame !== page.mainFrame());
  assert(frame, "Expected the selected action's live frame");
  const cdp = await page.context().newCDPSession(frame);
  try {
    const debuggerTrace = await observeDebugger(cdp);
    await until(async () => debuggerTrace.parsed() > 0);
    const armed = await debuggerTrace.arm(source, "return isTitleOutput(result) ? result : invalidInput;", build.id, title);
    try {
      await action(page).click();
      const [pause] = await Promise.all([armed.proof, result(page, output)]);
      console.log(JSON.stringify({ pause, initial: slot(initial), edited: slot(updated), siblings: updated.plugins.filter((plugin) => plugin.name !== name) }));
    } finally {
      await armed.close();
    }
  } finally {
    await cdp.detach();
  }
  return build;
}

async function rejected(page: Page, app: App, source: string) {
  const release = Promise.withResolvers<void>();
  let held: string | undefined;
  const artifacts = `${app.producer.origin}/artifacts/*.js`;
  await page.route(
    artifacts,
    async (route) => {
      const original = await route.fetch();
      assert.equal(original.status(), 200);
      held = new URL(route.request().url()).pathname;
      await release.promise;
      await route.fulfill({ response: original }).catch(() => undefined);
    },
    { times: 1 },
  );
  try {
    await writeFile(join(app.scratch, handler), `${source}\nconsole.log("stale candidate");\n`);
    const stale = slot(await publication(app, 2)).build;
    await until(async () => held === stale.url);
    const badFactory = `${source.replace("export const factory", "const previousFactory")}\nvoid previousFactory;\nexport const factory = {
  async activate() { console.log("activated rejected candidate"); return { success: false, error: { code: "initialization-failed" } }; },
};\n`;
    await writeFile(join(app.scratch, handler), badFactory);
    const failed = slot(await publication(app, 3)).build;
    await diagnostics(page, "cancelled", stale.id).waitFor({ state: "attached" });
    release.resolve();
    await diagnostics(page, "activation-failed", failed.id).waitFor({ state: "attached" });
    await runTitle(page, "Rejected Activation Witness", "rejected activation witness");
    return [stale, failed];
  } finally {
    release.resolve();
  }
}

async function tampered(page: Page, app: App, source: string) {
  let tamper: { bytes: number; expected: string; actual: string } | undefined;
  await page.route(
    `${app.producer.origin}/artifacts/*.js`,
    async (route) => {
      const response = await route.fetch();
      const original = await response.body();
      const body = Buffer.from(original.toString("utf8").replace("tamper-original", "tamper-modified"));
      assert.equal(body.byteLength, original.byteLength);
      const expected = createHash("sha256").update(original).digest("hex");
      const actual = createHash("sha256").update(body).digest("hex");
      assert.notEqual(expected, actual);
      assert.equal(response.headers().etag, `"${expected}"`);
      tamper = { bytes: body.byteLength, expected, actual };
      await route.fulfill({ response, body });
    },
    { times: 1 },
  );
  await writeFile(join(app.scratch, handler), `${source}\nconsole.log("tamper-original");\n`);
  const build = slot(await publication(app, 4)).build;
  await diagnostics(page, "integrity-mismatch", build.id).waitFor({ state: "attached" });
  assert.equal(tamper?.expected, build.id);
  assert.equal(tamper?.bytes, build.bytes);
  await runTitle(page, "Tampered Bytes Witness", "tampered bytes witness");
  console.log(JSON.stringify({ tamper }));
  return build;
}

async function verify(page: Page, app: App) {
  const trace = await witness(page, app.producer.origin);
  const initial = await catalog(app);
  const source = await readFile(join(app.scratch, handler), "utf8");
  const edited = source.replace("initial.toUpperCase()", "initial.toLowerCase()");
  assert.notEqual(source, edited);
  await cold(page, app.url, trace);
  assert.deepEqual(trace.artifacts, [slot(initial).build.url]);
  await broken(page, app, initial);
  const good = await editAndDebug(page, app, initial, edited);
  const rejectedBuilds = await rejected(page, app, edited);
  const modified = await tampered(page, app, edited);
  assert.deepEqual(
    trace.artifacts,
    [slot(initial).build, good, ...rejectedBuilds, modified].map(({ url }) => url),
  );
  for (const { id } of [...rejectedBuilds, modified]) assert.equal(await diagnostics(page, "selected", id).count(), 0);
  assert.equal(await page.locator("iframe[data-build]").count(), 1);
  assert.equal(await page.locator("iframe[data-build]").getAttribute("data-build"), good.id);
  await page.getByLabel("Local example role").selectOption("local-reader");
  await diagnostics(page, "retired", good.id).waitFor({ state: "attached" });
  assert.equal(await page.locator("iframe[data-build]").count(), 0);
  await action(page).click();
  await result(page, /Action denied/);
  assert.deepEqual(trace.lifecycle(), { navigations: 1, attached: 3, detached: 3 });
  assert.deepEqual(JSON.parse((await trace.ports()) ?? "{}"), { opened: 3, closed: 3, listeningAtClose: 0 });
  const [deadline, ...swaps]: number[] = JSON.parse((await page.locator("html").getAttribute("data-deadlines")) ?? "[]");
  assert(deadline && swaps.length === 2 && swaps.every((value) => value === deadline), "Swaps must inherit the original grant deadline");
  assert.deepEqual(trace.errors, []);
  assert(!trace.logs.some((text) => /stale candidate|tamper-(?:original|modified)/.test(text)));
  assert.equal(trace.logs.filter((text) => text === "activated rejected candidate").length, 1);
  assert.equal(await readFile(join(import.meta.dir, "../../examples/host-plugin-quickstart", handler), "utf8"), source);
  console.log(JSON.stringify({ artifacts: trace.artifacts, ...trace.lifecycle(), ports: await trace.ports() }));
}

async function disconnect(page: Page, app: App) {
  const trace = await witness(page, app.producer.origin);
  const slug = (await catalog(app)).plugins.find(({ name }) => name === "@pylons-demo/slugify-title")?.build;
  assert(slug);
  await page.goto(app.url);
  await page.getByText("Title action discovery complete.", { exact: true }).waitFor();
  await page.getByText("Title actions", { exact: true }).click();
  await page.getByRole("button", { name: "Generate URL slug" }).click();
  await result(page, "a-note-for-tomorrow");
  await app.producer.close();
  await page.getByText(`Dev · retired · @pylons-demo/slugify-title · ${slug.id}`, { exact: true }).waitFor({ state: "attached" });
  assert.deepEqual(trace.artifacts, [slug.url]);
  assert.deepEqual(trace.lifecycle(), { navigations: 1, attached: 1, detached: 1 });
  assert.deepEqual(JSON.parse((await trace.ports()) ?? "{}"), { opened: 1, closed: 1, listeningAtClose: 0 });
  console.log(JSON.stringify({ producerDisconnected: true, ...trace.lifecycle(), ports: await trace.ports() }));
}

const app = await launchEditor();
try {
  const browser = await chromium.launch({ executablePath: process.env.PYLONS_CHROMIUM ?? "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    console.log(`Bun ${Bun.version}; Chromium ${browser.version()}`);
    const page = await browser.newPage();
    page.setDefaultTimeout(7500);
    await verify(page, app);
    await page.close();
    await verifyRecovery(browser, app);
    const remaining = await browser.newPage();
    remaining.setDefaultTimeout(7500);
    await disconnect(remaining, app);
  } finally {
    await browser.close();
  }
} finally {
  await app.close();
}
await assert.rejects(fetch(`${app.producer.origin}/catalog`, { signal: AbortSignal.timeout(1000) }));
