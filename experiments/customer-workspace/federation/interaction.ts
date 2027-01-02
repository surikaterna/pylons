import { equal } from "node:assert/strict";
import type { Page } from "playwright-core";

export const initial = "Customer: Ada";
export const expanded = `${initial} (3 characters)`;

export function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

// Both hosts hold detail until the second activation.
export async function interaction(page: Page, detail: string, pending: () => Promise<void>) {
  const card = button(page, initial);
  await card.waitFor();
  await page.keyboard.press("Tab");
  equal(await card.evaluate((node) => node === document.activeElement), true);
  await Promise.all([page.waitForRequest(detail), page.keyboard.press("Enter")]);
  await pending();
  await card.click();
  await button(page, expanded).click();
  equal(await button(page, expanded).isVisible(), true);
  console.log(initial, "→ Enter + pending click →", expanded, "→ repeat");
}
