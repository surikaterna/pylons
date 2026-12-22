import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import type { Page } from "playwright-core";
import { field as property } from "./vendor";
import { editable, type Watcher } from "./watch";

export async function snapshot(page: Page) {
  return page.evaluateHandle(async () => {
    const { services, root } = customerFixture;
    const { editor, runtime, records } = services;
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const late = records
      .lookup("9", () => {
        ready.resolve();
        return release.promise;
      })
      .catch((error: unknown) => String(error));
    await ready.promise;
    return { services, root, runtime, lease: editor.lease(), field: document.querySelector("input"), document, release, late };
  });
}

export async function changed(page: Page, old: string) {
  await page.waitForFunction((old) => {
    const digest = customerFixture.services.records.digest();
    return digest && digest !== old;
  }, old);
}

export function checkModule(records: Watcher, source: string) {
  const digest = records.latest();
  const code = records.modules.get(`/records/${digest}.js`);
  assert(code);
  assert.equal(createHash("sha256").update(code).digest("hex"), digest);
  const data = /sourceMappingURL=data:application\/json;base64,(\S+)/.exec(code)?.[1];
  assert(data);
  const map: unknown = JSON.parse(Buffer.from(data, "base64").toString());
  assert.deepEqual(property(map, "sources"), ["records.ts"]);
  assert.deepEqual(property(map, "sourcesContent"), [source]);
}

export async function preserved(before: Awaited<ReturnType<typeof snapshot>>) {
  assert(
    await before.evaluate((old) => {
      const { root, services } = customerFixture;
      return (
        document === old.document &&
        root === old.root &&
        services === old.services &&
        services.runtime === old.runtime &&
        services.editor.lease() === old.lease &&
        old.lease?.active() &&
        old.field === document.querySelector("input")
      );
    }),
  );
}

export async function incompatible(page: Page, records: Watcher, a: string) {
  writeFileSync(editable, "export async function records(input: string): Promise<string> { return input; }");
  while (!records.rejected() && records.latest() === a) await setTimeout(10);
  assert.equal(records.latest(), a);
  assert.equal(records.modules.size, 1);
  assert.equal(records.publications(), 1);
  const state = await page.evaluate(async () => {
    const { records } = customerFixture.services;
    return { digest: records.digest(), customer: await records.lookup("3") };
  });
  assert.deepEqual(state, { digest: a, customer: { id: "3", name: "Ada" } });
}

async function retireClick(page: Page, source: string, b: string) {
  // Hold C at import so the suspended B click starts inside Core's invocation deadline.
  const requested = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  await page.route(
    "**/records/*.js*",
    async (route) => {
      requested.resolve();
      await proceed.promise;
      await route.continue();
    },
    { times: 1 },
  );
  writeFileSync(`${editable}.tmp`, source.replace("Ada", "Lin"));
  renameSync(`${editable}.tmp`, editable);
  await requested.promise;
  try {
    await page.getByRole("button", { name: "Next customer" }).click();
    await page.waitForFunction(() => customerFixture.services.trace.at(-1) === "invoke customers.records");
  } finally {
    proceed.resolve();
  }
  await changed(page, b);
  await page.getByText("Grace #2").waitFor();
}

export async function serviceCheck(page: Page, records: Watcher) {
  const field = page.getByRole("textbox", { name: "Order draft" });
  await page.getByText("Ada #1").waitFor();
  await field.fill("rush");
  await page.getByRole("button", { name: "Before: 0" }).click();
  const before = await snapshot(page);
  const source = readFileSync(editable, "utf8");
  const a = records.latest();
  await incompatible(page, records, a);
  const grace = source.replace("Ada", "Grace").replace("return {", 'if (id === "1") await new Promise<void>(() => {}); return {');
  writeFileSync(editable, grace);
  await changed(page, a);
  assert.equal(
    await before.evaluate(({ release, late }) => {
      release.resolve();
      return late;
    }),
    "Error: stale result",
  );
  const b = records.latest();
  checkModule(records, grace);
  const saves = records.saves();
  writeFileSync(editable, grace);
  while (records.saves() === saves) await setTimeout(10);
  assert.equal(records.latest(), b);
  await page.getByRole("button", { name: "Next customer" }).click();
  await page.getByText("Grace #2").waitFor();
  await retireClick(page, source, b);
  assert.equal(records.publications(), 3);
  await page.getByRole("button", { name: "Next customer" }).click();
  await page.getByText("Lin #1").waitFor();
  await page.getByRole("button", { name: "Before: 1" }).waitFor();
  assert.equal(await field.inputValue(), "rush");
  await preserved(before);
  await cleanup(page);
  await sharedReservations(page, [a, b, records.latest()]);
  await before.dispose();
  console.log("Shared reservations, incompatible edit retention, guarded swaps, stale result, suspended click, editor and retirement passed");
}

async function sharedReservations(page: Page, digests: string[]) {
  // After shutdown, conflicting versions must still be refused by the very same owner.
  const plugins = ["customers", "orders", ...digests.map((digest) => `refresh-${digest}`), "unused"];
  const conflicts = await page.evaluate((ids) => {
    const { versionOwnership } = customerFixture.services;
    const extensionId = "probe";
    const binding = {
      extensionId,
      artifactKey: "probe",
      artifactVersion: "1",
      loaderId: "local",
      locator: "memory:probe",
      integrity: { algorithm: "sha256", digest: "a".repeat(64) },
    } as const;
    return ids.map((pluginId) => versionOwnership.reserve({ definition: { pluginId, definitionVersion: "99.0.0" }, extensionId, host: "browser", binding }));
  }, plugins);
  assert.deepEqual(conflicts, [false, false, false, false, false, true]);
}

async function cleanup(page: Page) {
  const state = await page.evaluate(async () => {
    const { trace, editor, records } = customerFixture.services;
    const invalid = await records.lookup("").catch((error: unknown) => String(error));
    await customerFixture.close();
    return { trace, counts: editor.counts(), invalid, closed: !records.digest() && !editor.lease()?.active() };
  });
  assert.equal(state.invalid, "Error: invalid input");
  assert(state.closed);
  assert.deepEqual(state.counts, [1, 1, 1, 1, 1, 1, 0]);
  const records = (actions: string) => actions.split(" ").map((action) => `${action} customers.records`);
  assert.deepEqual(state.trace.slice(0, -2), [
    "load customers.warmup",
    "start customers.warmup",
    ...records("load start invoke invoke invoke load start stop invoke load invoke start stop invoke"),
  ]);
  assert.deepEqual(state.trace.slice(-2).sort(), ["stop customers.records", "stop customers.warmup"]);
}
