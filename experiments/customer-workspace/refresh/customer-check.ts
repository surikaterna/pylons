import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import type { Page } from "playwright-core";

export const initial = ["load customers.warmup", "start customers.warmup", "load customers.records", "start customers.records", "invoke customers.records"];

export async function running(page: Page, trace: string[]) {
  const state = await page.evaluate(() => {
    const { editor, trace } = customerFixture.services;
    return { trace, counts: editor.counts(), active: editor.lease()?.active() };
  });
  assert.deepEqual(state, { trace, counts: [1, 1, 1, 1, 0, 0, 0], active: true });
}

export async function teardown(page: Page, expected: string[]) {
  const state = await page.evaluate(async () => {
    const { editor, trace } = customerFixture.services;
    await customerFixture.close();
    return { trace, counts: editor.counts(), active: editor.lease()?.active(), children: document.querySelector("main")?.childElementCount };
  });
  assert.deepEqual(state.counts, [1, 1, 1, 1, 1, 1, 0]);
  assert.equal(state.active, false);
  assert.equal(state.children, 0);
  assert.deepEqual(state.trace.slice(0, -2), expected);
  assert.deepEqual(state.trace.slice(-2).sort(), ["stop customers.records", "stop customers.warmup"]);
}

export async function prepare(page: Page) {
  const field = page.getByRole("textbox", { name: "Order draft" });
  await page.getByRole("heading", { name: "Customer details" }).waitFor();
  await page.getByText("Ada #1").waitFor();
  await page.getByRole("button", { name: "Before: 0" }).click();
  await field.fill("rush");
  await page.getByText("Draft: rush", { exact: true }).waitFor();
  await running(page, initial);
  return page.evaluateHandle(() => {
    const { root, services } = customerFixture;
    const { editor, runtime, records } = services;
    return { document, root, services, runtime, records, editor: editor.runtime, lease: editor.lease(), field: document.querySelector("input") };
  });
}

export async function unchanged(before: Awaited<ReturnType<typeof prepare>>) {
  assert(
    await before.evaluate((old) => {
      const { root, services } = customerFixture;
      return (
        old.document === document &&
        root === old.root &&
        services === old.services &&
        services.records === old.records &&
        services.runtime === old.runtime &&
        services.editor.runtime === old.editor &&
        services.editor.lease() === old.lease &&
        old.field === document.querySelector("input") &&
        old.field?.value === "rush"
      );
    }),
  );
}

export async function customerCheck(page: Page, file: string) {
  const before = await prepare(page);
  writeFileSync(file, readFileSync(file, "utf8").replace("Before:", "After:"));
  await page.getByRole("button", { name: "After: 1" }).waitFor();
  await unchanged(before);
  await running(page, initial);
  await page.getByRole("button", { name: "After: 1" }).click();
  await page.getByRole("button", { name: "After: 2" }).waitFor();
  await page.getByRole("button", { name: "Next customer" }).click();
  await page.getByText("Ada #2").waitFor();
  await page.getByRole("textbox", { name: "Order draft" }).fill("packed");
  await page.getByText("Draft: packed", { exact: true }).waitFor();
  const expected = [...initial, "invoke customers.records"];
  await running(page, expected);
  await teardown(page, expected);
  console.log("Customer refresh, draft, lease, provider counts, actions and teardown passed");
}
