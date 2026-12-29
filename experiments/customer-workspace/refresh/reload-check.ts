import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import type { Page, WebSocket } from "playwright-core";
import { changed, preserved, snapshot } from "./service-check";
import { editable, type Watcher } from "./watch";

const boundary = "fixture/main.tsx";
const host = () => readFileSync(boundary, "utf8");

async function prepare(page: Page, file: string, records: Watcher, source: string) {
  await page.getByRole("button", { name: "Before: 0" }).click();
  await page.getByRole("textbox").fill("rush");
  const before = await snapshot(page);
  writeFileSync(file, readFileSync(file, "utf8").replace("Before:", "After:"));
  await page.getByRole("button", { name: "After: 1" }).waitFor();
  const first = records.latest();
  writeFileSync(editable, source.replace("Ada", "Grace").replace("return {", 'if (id === "2") await new Promise<void>(() => {}); return {'));
  await changed(page, first);
  await preserved(before);
  assert.equal(await page.getByRole("textbox").inputValue(), "rush");
  await before.evaluate(({ release, late }) => {
    release.resolve();
    return late;
  });
  await before.dispose();
}

async function hold(page: Page) {
  return page.evaluateHandle(async () => {
    const { services, root } = customerFixture;
    const { close, records, trace } = services;
    const unmount = root.unmount.bind(root);
    const schedule = records.schedule;
    const finished = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const counts = { closes: 0, unmounts: 0, schedules: 0 };
    root.unmount = () => {
      counts.unmounts++;
      unmount();
    };
    records.schedule = (digest) => {
      counts.schedules++;
      return schedule(digest);
    };
    services.close = async () => {
      counts.closes++;
      await close();
      finished.resolve();
      await release.promise;
    };
    const ready = Promise.withResolvers<void>();
    const publish = Promise.withResolvers<void>();
    const late = records
      .lookup("1", () => {
        ready.resolve();
        return publish.promise;
      })
      .catch((error: unknown) => String(error));
    await ready.promise;
    return { finished: finished.promise, release, counts, publish, late, trace, offset: trace.length };
  });
}

async function retiring(page: Page, hmr: WebSocket, source: string) {
  const probe = await hold(page);
  await page.getByRole("button", { name: "Next customer" }).click();
  await page.waitForFunction(({ trace, offset }) => trace[offset] === "invoke customers.records", probe);
  writeFileSync(boundary, host().replace("<Customer {...running.screen} />", "<article><Customer {...running.screen} /></article>"));
  const state = await probe.evaluate(async ({ finished, publish, late, trace, offset }) => {
    await finished;
    publish.resolve();
    const { editor, records } = customerFixture.services;
    const refused = await records.lookup("1").catch((error: unknown) => String(error));
    return { refused, late: await late, trace: trace.slice(offset), counts: editor.counts(), active: editor.lease()?.active() };
  });
  assert.equal(state.refused, "Error: unavailable");
  assert.equal(state.late, "Error: stale result");
  assert.deepEqual(state.counts, [1, 1, 1, 1, 1, 1, 0]);
  assert.equal(state.active, false);
  assert.equal(state.trace.shift(), "invoke customers.records");
  assert.deepEqual(state.trace.sort(), ["stop customers.records", "stop customers.warmup"]);
  assert.equal(await page.locator("main > *").count(), 0);
  const saved = hmr.waitForEvent("framereceived", ({ payload }) => payload.toString().includes('"event":"customer:records"'));
  writeFileSync(editable, source.replace("Ada", "Lin"));
  await saved;
  const duplicate = hmr.waitForEvent("framereceived", ({ payload }) => payload.toString().includes('"event":"customer:reload"'));
  writeFileSync(boundary, host().replace("<article>", '<article aria-label="New host">'));
  await duplicate;
  assert.deepEqual(await probe.evaluate(({ counts }) => counts), { closes: 1, unmounts: 1, schedules: 0 });
  return probe;
}

async function fresh(page: Page, records: Watcher) {
  await page.getByRole("article", { name: "New host" }).getByText("Lin #1").waitFor();
  await page.getByRole("button", { name: "After: 0" }).waitFor();
  assert.equal(await page.getByRole("textbox").inputValue(), "");
  await page.getByRole("textbox").fill("new");
  await page.getByText("Draft: new").waitFor();
  await page.getByRole("button", { name: "Next customer" }).click();
  await page.getByText("Lin #2").waitFor();
  const state = await page.evaluate(() => {
    const { trace, editor, records } = customerFixture.services;
    return { trace, digest: records.digest(), counts: editor.counts(), roots: document.documentElement.dataset.roots };
  });
  assert.equal(state.roots, "1");
  assert.equal(state.digest, records.latest());
  assert.deepEqual(state.counts, [1, 1, 1, 1, 0, 0, 0]);
  assert.deepEqual(state.trace, [
    "load customers.warmup",
    "start customers.warmup",
    "load customers.records",
    "start customers.records",
    "invoke customers.records",
    "invoke customers.records",
  ]);
}

async function blocked(page: Page, errors: string[]) {
  await page.evaluate(() => {
    const { trace } = customerFixture.services;
    const push = trace.push.bind(trace);
    trace.push = (...items) => {
      const count = push(...items);
      if (items.includes("stop customers.records")) throw Error("Injected shutdown fault");
      return count;
    };
  });
  const failure = page.waitForEvent("console", (message) => message.type() === "error" && message.text().startsWith("Host reload blocked"));
  writeFileSync(boundary, host().replace("New host", "Blocked"));
  const message = await failure;
  assert.match(message.text(), /Shutdown failed/);
  assert.equal(errors.shift(), message.text());
  assert.equal(await page.locator("main > *").count(), 0);
  assert(await page.evaluate(() => !customerFixture.services.records.digest() && !customerFixture.services.editor.lease()?.active()));
}

export async function reloadCheck(page: Page, file: string, records: Watcher, errors: string[], hmr: WebSocket) {
  let documents = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest()) documents++;
  });
  await page.addInitScript(() => {
    const roots = new Set<unknown>();
    Object.defineProperty(window, "__REACT_DEVTOOLS_GLOBAL_HOOK__", {
      value: {
        supportsFiber: true,
        renderers: new Map<number, unknown>(),
        inject: () => 1,
        onCommitFiberRoot(_: number, root: unknown) {
          roots.add(root);
          document.documentElement.dataset.roots = String(roots.size);
        },
        onCommitFiberUnmount() {},
      },
    });
  });
  const source = readFileSync(editable, "utf8");
  await prepare(page, file, records, source);
  const probe = await retiring(page, hmr, source);
  assert.equal(documents, 0);
  const connected = page.waitForEvent("console", (message) => message.text().includes("[vite] connected"));
  await probe.evaluate(({ release }) => release.resolve());
  await connected;
  await fresh(page, records);
  // Avoid the pinned watcher's 50 ms same-path suppression window.
  await setTimeout(60);
  await blocked(page, errors);
  assert.equal(documents, 1);
  console.log("Awaited host reload, stale actions fenced, latest records, single fresh root, reset and blocked shutdown passed");
}
