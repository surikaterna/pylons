import { deepStrictEqual, equal } from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => route.abort());
  await page.addScriptTag({ path: "timing.js" });
  const { batch, rows } = await page.evaluate(() => window.measure());
  await page.close();
  deepStrictEqual(errors, []);
  console.log("Chromium", browser.version(), "batch", batch, "us/slot nearest rank");
  for (const mode of ["feed", "retained", "projected"]) {
    const samples = rows.filter((row) => row.mode === mode);
    equal(samples.length, 30);
    for (const key of ["init", "update", "reconnect"] as const) {
      const raw = samples.map((row) => row[key]);
      const sorted = raw.toSorted((a, b) => a - b);
      console.log(JSON.stringify({ mode, key, raw, p50: sorted[14], p95: sorted[28], max: sorted[29] }));
    }
    for (const key of ["acquired", "returned", "readers", "listeners"] as const) {
      const total = samples.reduce((sum, row) => sum + row[key], 0);
      equal(total, key === "acquired" || key === "returned" ? batch * samples.length * 4 : 0);
      console.log(mode, key, total);
    }
  }
} finally {
  await browser.close();
}
