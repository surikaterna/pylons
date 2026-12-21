import { deepStrictEqual, equal } from "node:assert/strict";
import { type Browser, chromium, type Page } from "playwright-core";
import { pins } from "../artifacts/operator.ts";
import type { Mode } from "./client.ts";
import { bundle, fixture, type Remote } from "./fixture.ts";

type Step = Exclude<keyof typeof globalThis.customer, "metadata" | "close" | "missing">;
const steps = {
  startup: { remote: "warmup", value: true },
  details: { remote: "records", value: { id: "1", name: "Ada" } },
  repeat: { remote: "records", value: { id: "2", name: "Ada" } },
  history: { remote: "historyRecords", value: [{ revision: 1, name: "Ada" }] },
  rename: { remote: "rename", value: { proposedName: "Grace" } },
} as const;

async function initialize(page: Page, mode: Mode) {
  const metadata = await page.evaluate(async (scenario) => {
    globalThis.customer = await globalThis.customerOpen(scenario);
    return globalThis.customer.metadata();
  }, mode);
  deepStrictEqual(metadata, {
    selected: ["historyRecords", "records", "rename", "warmup"],
    list: ["details", "history", "ink", "rename"],
    theme: { tokens: { surface: "#ffffff", foreground: "#172033", accent: "#2648ad" } },
    intents: [{ kind: "resolved", id: "details" }, { kind: "unresolved" }, { kind: "ambiguous" }],
  });
  equal(await page.evaluate(() => globalThis.customer.missing().catch((error: Error) => error.message)), "missing view target");
  deepStrictEqual(await page.evaluate(() => globalThis.customerStatus()), { loads: [], diagnostics: [], trace: [], containers: [], scripts: 0 });
}

async function positive(page: Page, sequence: Step[], check: ReturnType<typeof fixture>["check"]) {
  const remotes: Remote[] = [];
  const trace: string[] = [];
  for (const step of sequence) {
    const { remote, value } = steps[step];
    deepStrictEqual(await page.evaluate((key) => globalThis.customer[key](), step), value);
    if (step !== "repeat") {
      remotes.push(remote);
      trace.push(`evaluate customers.${remote}`, `start customers.${remote}`);
    }
    if (step !== "startup") trace.push(`invoke customers.${remote}`);
    await check(remotes);
    deepStrictEqual(await page.evaluate(() => globalThis.customerStatus()), {
      loads: remotes.map((id) => `${id} ok`),
      diagnostics: [],
      trace,
      containers: remotes.map((id) => `customer_${id}`),
      scripts: 0,
    });
  }
  equal(await page.evaluate(() => globalThis.customer.close()), true);
  const final = await page.evaluate(() => globalThis.customerStatus());
  deepStrictEqual(final.trace.slice(0, trace.length), trace);
  deepStrictEqual(final.trace.slice(trace.length).sort(), remotes.map((id) => `stop customers.${id}`).sort());
  await check(remotes);
  console.log(sequence.join(" → ") || "discovery", remotes.map((id) => `${id}:${pins[id].bytes}`).join(", ") || "0 bytes");
}

async function negative(page: Page, mode: Exclude<Mode, "normal">, check: ReturnType<typeof fixture>["check"]) {
  equal(await page.evaluate(() => globalThis.customer.details().catch((error: Error) => error.message)), "unavailable");
  equal(await page.evaluate(() => globalThis.customer.close()), true);
  const corrupt = mode === "corrupt";
  deepStrictEqual(await page.evaluate(() => globalThis.customerStatus()), {
    loads: mode === "denied" ? [] : [corrupt ? "records integrity-mismatch" : "records denied"],
    diagnostics: mode === "denied" ? ["admission-denied"] : corrupt ? ["load-failed", "load-failed"] : ["load-failed"],
    trace: [],
    containers: [],
    scripts: 0,
  });
  await check(corrupt ? ["records"] : []);
  console.log(mode, corrupt ? `rejected ${pins.records.bytes} bytes before evaluation` : "0 bytes");
}

async function realm(browser: Browser, host: Buffer, mode: Mode, sequence: Step[] = []) {
  const page = await browser.newPage({ serviceWorkers: "block" });
  const server = fixture(page, host, mode === "corrupt");
  try {
    await page.goto(server.origin);
    await initialize(page, mode);
    await server.check([]);
    if (mode === "normal") await positive(page, sequence, server.check);
    else await negative(page, mode, server.check);
  } finally {
    await page.close();
    await server.stop();
  }
}

const host = await bundle();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
try {
  console.log("Chromium", browser.version());
  const cases: Step[][] = [[], ["startup"], ["details", "repeat"], ["history"], ["rename"], ["startup", "details"]];
  for (const sequence of cases) await realm(browser, host, "normal", sequence);
  for (const mode of ["denied", "missing", "invalid", "corrupt"] as const) await realm(browser, host, mode);
} finally {
  await browser.close();
}
