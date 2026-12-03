import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Browser, Page } from "playwright-core";
import { record } from "../../examples/host-plugin-quickstart/dev/peer.js";
import { launchEditor } from "../../examples/host-plugin-quickstart/dev/run.js";
import { discover } from "../../packages/dev/src/plugins.js";
import { startFixtureWorker } from "../../packages/dev/test/fixture-worker.js";
import { traceList, tracePorts } from "./dev-trace.js";

type Worker = Awaited<ReturnType<typeof startFixtureWorker>>;
const name = "@pylons-demo/title-case";
const sibling = "@pylons-demo/slugify-title";
const title = "Keep This Title";
const action = (page: Page) => page.getByRole("button", { name: "Convert to title case" });
const input = (page: Page) => page.getByLabel("Document title");
const result = (page: Page) => page.locator("#action-result");
const frames = (page: Page) => page.locator("iframe[data-build]");

function body(cursor: number, capabilityId = "title-case.convert") {
  return `export const factory = {
  async activate({ providers }) {
    const registered = providers.register({ capabilityId: ${JSON.stringify(capabilityId)}, contractVersion: "2" }, {
      async invoke(title) { return { success: true, data: ${cursor === 0 ? "title" : JSON.stringify(`build ${cursor}`)} }; },
    });
    return registered.success ? { success: true, data: { async cleanup() { return { success: true, data: undefined }; } } } : registered;
  },
};\n`;
}

const digest = (cursor: number) => createHash("sha256").update(body(cursor)).digest("hex");
const pathFor = (cursor: number) => `/artifacts/${digest(cursor)}.js`;

async function workerFor(root: string, origin: string) {
  const plugins = await discover(root, ["author/*"], { entry: "handler.ts", sharedSources: ["author/providers.ts", "title-contract.ts"] });
  const initial = plugins.map(({ metadata }) => {
    const activation = metadata.definition.extensions[0]?.activation;
    return activation?.kind === "demand-capability" ? { metadata, source: body(0, activation.capability.capabilityId) } : { metadata };
  });
  return startFixtureWorker(initial, origin);
}

function publish(worker: Worker, first: number, last = first) {
  return worker.publish(
    Array.from({ length: last - first + 1 }, (_, index) => ({ name, source: body(first + index) })),
    last,
  );
}

async function hold(page: Page, url: string, capture = false) {
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    url,
    async (route) => {
      try {
        const response = capture ? await route.fetch({ timeout: 5000 }) : undefined;
        held.resolve();
        await release.promise;
        if (response) await route.fulfill({ response });
        else await route.continue();
      } catch (error) {
        held.reject(error); // Once held, a fenced poll may already have been aborted.
      }
    },
    { times: 1 },
  );
  return {
    async held() {
      const deadline = setTimeout(() => held.reject(new Error(`Timed out holding ${url}`)), 7500);
      try {
        await held.promise;
      } finally {
        clearTimeout(deadline);
      }
    },
    release: release.resolve,
  };
}

function trace(page: Page, origin: string) {
  const paths: string[] = [];
  let catalogs = 0;
  let navigations = 0;
  page.on("request", (request) => {
    if (!request.url().startsWith(`${origin}/`)) return;
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/artifacts/")) paths.push(pathname);
    if (pathname === "/catalog") catalogs++;
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations++;
  });
  return { paths, catalogs: () => catalogs, navigations: () => navigations };
}

function poll(page: Page, origin: string, cursor: number, status: number) {
  return page.waitForResponse((response) => response.url() === `${origin}/changes?after=${cursor}` && response.status() === status);
}

async function open(page: Page, editor: string) {
  page.setDefaultTimeout(7500);
  await tracePorts(page);
  await page.goto(editor);
  await page.getByText("Title action discovery complete.", { exact: true }).waitFor();
  await page.getByText("Title actions", { exact: true }).click();
  await input(page).fill(title);
}

async function selected(page: Page, cursor: number) {
  await page.getByText(`Dev · selected · ${name} · ${digest(cursor)}`, { exact: true }).waitFor({ state: "attached" });
}

async function assertOutput(page: Page, expected: string) {
  await action(page).click();
  await result(page)
    .getByText(expected, { exact: true })
    .waitFor()
    .catch(async (error: unknown) => {
      throw new Error(`Expected ${expected}, got ${await result(page).textContent()}`, { cause: error });
    });
}

async function expiredReader(page: Page, reader: Page, editor: string, worker: Worker) {
  const { origin } = worker;
  const traceEditor = trace(page, origin);
  const traceReader = trace(reader, origin);
  const editorPoll = await hold(page, `${origin}/changes?after=0`);
  const readerPoll = await hold(reader, `${origin}/changes?after=0`);
  try {
    await Promise.all([open(page, editor), open(reader, editor), editorPoll.held(), readerPoll.held()]);
    await reader.getByLabel("Local example role").selectOption("local-reader");
    await assertOutput(page, title);
    const initial = [...traceEditor.paths];
    assert.equal(initial.length, 1);
    await publish(worker, 1, 1024);
    const checkpoints = Promise.all([poll(page, origin, 0, 410), poll(reader, origin, 0, 410), poll(page, origin, 1024, 200), poll(reader, origin, 1024, 200)]);
    editorPoll.release();
    readerPoll.release();
    await checkpoints;
    await selected(page, 1024);
    assert.equal(await input(page).inputValue(), title);
    assert.equal(await result(page).textContent(), title);
    assert.deepEqual(await traceList(page, "invokes"), [title]);
    assert.deepEqual(traceEditor.paths, [...initial, pathFor(1024)]);
    assert.deepEqual(traceReader.paths, []);
    assert.deepEqual([traceEditor.catalogs(), traceReader.catalogs(), traceEditor.navigations(), traceReader.navigations()], [2, 2, 1, 1]);
    assert.equal(await frames(reader).count(), 0);
    await assertOutput(page, "build 1024");
    return traceEditor;
  } finally {
    editorPoll.release();
    readerPoll.release();
  }
}

async function evictedCandidate(page: Page, worker: Worker, traceEditor: ReturnType<typeof trace>) {
  const { origin } = worker;
  const oldPaths = [...traceEditor.paths];
  const artifact = await hold(page, `${origin}${pathFor(1025)}`);
  const late = await hold(page, `${origin}/changes?after=1025`, true);
  try {
    await publish(worker, 1025);
    await Promise.all([artifact.held(), late.held()]);
    await publish(worker, 1026, 1080);
    const missing = page.waitForResponse((response) => response.url() === `${origin}${pathFor(1025)}` && response.status() === 404);
    const resumed = Promise.all([missing, selected(page, 1080), poll(page, origin, 1080, 200)]);
    artifact.release();
    await resumed;
    late.release();
    await poll(page, origin, 1080, 200);
    assert.deepEqual(traceEditor.paths, [...oldPaths, pathFor(1025), pathFor(1080)]);
    assert.equal(traceEditor.catalogs(), 3);
    assert.equal(traceEditor.navigations(), 1);
    assert.equal(await input(page).inputValue(), title);
    assert.equal(await result(page).textContent(), "build 1024");
    assert.deepEqual(await traceList(page, "invokes"), [title, title]);
    await frames(page)
      .and(page.locator(`[data-build="${digest(1080)}"]`))
      .waitFor({ state: "attached" });
    await assertOutput(page, "build 1080");
    console.log(JSON.stringify({ retainedReader: 1024, missing: 1025, recovered: 1080, resyncs: traceEditor.catalogs() - 1, artifacts: traceEditor.paths }));
  } finally {
    artifact.release();
    late.release();
  }
}

async function injectMissing(page: Page, worker: Worker, cursor: number, before404?: () => Promise<void>) {
  await page.route(
    `${worker.origin}${pathFor(cursor)}`,
    async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await before404?.();
      await route.fulfill({ response, status: 404, body: "" });
    },
    { times: 1 },
  );
}

async function holdEviction(page: Page, worker: Worker, build: number, head: number) {
  const { origin } = worker;
  const seen = page.waitForRequest(`${origin}${pathFor(build)}`);
  const release = Promise.withResolvers<void>();
  await page.route(
    `${origin}${pathFor(build)}`,
    async (route) => {
      await release.promise;
      const evicted = await route.fetch();
      assert.equal(evicted.status(), 404);
      await worker.publish([{ name, source: body(build) }], head + 50);
      await route.fulfill({ response: evicted });
    },
    { times: 1 },
  );
  return { seen, release: release.resolve };
}

async function republishedCandidate(page: Page, worker: Worker, traceEditor: ReturnType<typeof trace>) {
  const { origin } = worker;
  const oldPaths = [...traceEditor.paths];
  const firstPoll = await hold(page, `${origin}/changes?after=1081`, true);
  const secondPoll = await hold(page, `${origin}/changes?after=1131`, true);
  const first = await holdEviction(page, worker, 1081, 1081);
  let second: Awaited<ReturnType<typeof holdEviction>> | undefined;
  try {
    const invokes = await traceList(page, "invokes");
    await publish(worker, 1081);
    await Promise.all([first.seen, firstPoll.held()]);
    second = await holdEviction(page, worker, 1081, 1131);
    await publish(worker, 1082, 1130);
    first.release();
    await Promise.all([second.seen, secondPoll.held()]);
    await publish(worker, 1132, 1180);
    const caughtUp = poll(page, origin, 1181, 200);
    second.release();
    await Promise.all([selected(page, 1081), caughtUp]);
    assert.deepEqual(traceEditor.paths, [...oldPaths, pathFor(1081), pathFor(1081), pathFor(1081)]);
    assert.equal(traceEditor.catalogs(), 5);
    assert.equal(traceEditor.navigations(), 1);
    assert.equal(await result(page).textContent(), "build 1080");
    assert.deepEqual(await traceList(page, "invokes"), invokes);
    await assertOutput(page, "build 1081");
    console.log(JSON.stringify({ real404s: 2, recoveredAt: 1181, fetched: traceEditor.paths.slice(oldPaths.length) }));
  } finally {
    first.release();
    second?.release();
    firstPoll.release();
    secondPoll.release();
  }
}

async function missingWithoutSlotProgress(page: Page, worker: Worker, traceEditor: ReturnType<typeof trace>, cursor: number, siblingOnly: boolean) {
  const { origin } = worker;
  const head = siblingOnly ? cursor + 1 : cursor;
  const late = await hold(page, `${origin}/changes?after=${cursor}`, true);
  const catalogs = traceEditor.catalogs();
  const oldPaths = [...traceEditor.paths];
  try {
    await injectMissing(page, worker, cursor, async () => {
      await late.held();
      if (siblingOnly) await worker.publish([{ name: sibling, source: body(head, "slugify-title.generate") }], head);
    });
    await Promise.all([page.waitForRequest(`${origin}/catalog`), publish(worker, cursor)]);
  } finally {
    late.release();
  }
  await poll(page, origin, head, 200);
  await poll(page, origin, head, 200);
  assert.deepEqual(traceEditor.paths, [...oldPaths, pathFor(cursor)]);
  assert.equal(traceEditor.catalogs(), catalogs + 1);
  await assertOutput(page, "build 1081");
}

async function coalescedRepublication(page: Page, worker: Worker, traceEditor: ReturnType<typeof trace>) {
  const { origin } = worker;
  const held = await hold(page, `${origin}/changes?after=1184`);
  const oldPaths = [...traceEditor.paths];
  const catalogs = traceEditor.catalogs();
  try {
    await held.held();
    await worker.publish(
      [
        { name, source: body(1185) },
        { name, source: body(1183) },
      ],
      1186,
    );
    const caughtUp = poll(page, origin, 1186, 200);
    held.release();
    await Promise.all([selected(page, 1183), caughtUp]);
    assert.deepEqual(traceEditor.paths, [...oldPaths, pathFor(1183)]);
    assert.equal(traceEditor.catalogs(), catalogs);
    await assertOutput(page, "build 1183");
  } finally {
    held.release();
  }
}

async function rejectedSnapshot(page: Page, worker: Worker, traceEditor: ReturnType<typeof trace>) {
  const { origin } = worker;
  await page.route(
    `${origin}/catalog`,
    async (route) => {
      const response = await route.fetch();
      const catalog: unknown = await response.json();
      assert(record(catalog) && Array.isArray(catalog.plugins));
      const plugins = catalog.plugins.filter((plugin: unknown) => record(plugin) && plugin.name !== sibling);
      await route.fulfill({ response, json: { ...catalog, plugins } });
    },
    { times: 1 },
  );
  await injectMissing(page, worker, 1187);
  await publish(worker, 1187);
  await page.getByText(/no longer matches the launcher’s approved slots/).waitFor({ state: "attached" });
  await frames(page).first().waitFor({ state: "detached" });
  await action(page).click();
  await result(page)
    .getByText(/no longer matches the launcher’s approved slots/)
    .waitFor();
  assert.equal(traceEditor.catalogs(), 8);
  assert.equal(traceEditor.navigations(), 1);
}

export async function verifyRetention(browser: Browser) {
  let worker: Worker | undefined;
  const app = await launchEditor(async (root, origin) => {
    worker = await workerFor(root, origin);
    return worker;
  });
  try {
    assert(worker);
    const page = await browser.newPage();
    const reader = await browser.newPage();
    try {
      const traceEditor = await expiredReader(page, reader, app.url, worker);
      await reader.close();
      await evictedCandidate(page, worker, traceEditor);
      await republishedCandidate(page, worker, traceEditor);
      await missingWithoutSlotProgress(page, worker, traceEditor, 1182, false);
      await missingWithoutSlotProgress(page, worker, traceEditor, 1183, true);
      await coalescedRepublication(page, worker, traceEditor);
      await rejectedSnapshot(page, worker, traceEditor);
    } finally {
      await reader.close();
      await page.close();
    }
  } finally {
    await app.close();
  }
}
