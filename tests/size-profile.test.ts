import { expect, test } from "bun:test";
import { assertSizeGraph, parseSizeProfile, selectSizeProfile, verifySizeEditorInputs } from "../scripts/size-profile.js";
import { verifyBundle } from "./quickstart/bundle-inputs.js";

const historical = "627f590d636a1d19270760e7badc049c747775db";
const lifetimeBase = "15ea843043a497b95e774825e8a35dfa0fd98954";
const leanGraph = [
  "@pylons/contracts",
  "@pylons/core",
  "@pylons/loader-mf",
  "@module-federation/error-codes",
  "@module-federation/runtime",
  "@module-federation/runtime-core",
  "@module-federation/sdk",
];
const zodGraph = [...leanGraph, "zod"];

test("only the exact historical before revision expects Zod", () => {
  const profile = selectSizeProfile("before", historical);
  expect(profile).toBe("historical-zod-baseline");
  expect(() => assertSizeGraph(profile, zodGraph)).not.toThrow();
  expect(() => assertSizeGraph(profile, leanGraph)).toThrow("unexpected installed package graph");
  expect(selectSizeProfile("before", historical.slice(0, 7))).toBe("lean-baseline");
});

test("lean before and all after measurements require the exact no-Zod graph", () => {
  expect(selectSizeProfile("before", lifetimeBase)).toBe("lean-baseline");
  expect(selectSizeProfile("after", historical)).toBe("candidate");
  for (const profile of [selectSizeProfile("before", lifetimeBase), selectSizeProfile("after", historical)]) {
    expect(() => assertSizeGraph(profile, leanGraph)).not.toThrow();
    expect(() => assertSizeGraph(profile, zodGraph)).toThrow("unexpected installed package graph");
    expect(() => assertSizeGraph(profile, leanGraph.slice(1))).toThrow("unexpected installed package graph");
  }
});

test("an ambiguous or omitted consumer profile does not select a fallback", () => {
  expect(() => parseSizeProfile("baseline")).toThrow("Unknown size profile");
  expect(() => parseSizeProfile(undefined)).toThrow("Unknown size profile");
});

test.each([
  "node_modules/@pylons/core/dist/host.js",
  "node_modules/@pylons/core/dist/host-cleanup.js",
  "node_modules/@pylons/core/dist/host-clock.js",
  "node_modules/@pylons/contracts/dist/abort.js",
  "node_modules/@pylons/core/dist/local-debug.js",
  "node_modules/@pylons/core/dist/local-plan.js",
  "node_modules/@pylons/core/dist/candidate.js",
  "examples/host-plugin-quickstart/dev/editor.ts",
  "node_modules/@pylons/loader-mf/dist/devhost/runtime.js",
  "node_modules/vite/dist/node/index.js",
  "hidden-chunk.js",
])("the ordinary packed gate and every measurement profile reject %s", async (input) => {
  const error = `Unexpected normal editor input: ${input}`;
  await expect(verifyBundle([input])).rejects.toThrow(error);
  for (const profile of ["historical-zod-baseline", "lean-baseline", "candidate"] as const) {
    await expect(verifySizeEditorInputs(profile, [input])).rejects.toThrow(error);
  }
});

test("the historical exception applies only to its Zod browser inputs", async () => {
  const zod = "node_modules/zod/v3/index.js";
  await expect(verifySizeEditorInputs("lean-baseline", [zod])).rejects.toThrow("Unexpected normal editor input");
  await expect(verifySizeEditorInputs("candidate", [zod])).rejects.toThrow("Unexpected normal editor input");
  await expect(verifySizeEditorInputs("historical-zod-baseline", [zod])).rejects.toThrow("Bundle did not use installed");
  await expect(verifySizeEditorInputs("historical-zod-baseline", ["node_modules/zod/v4/index.js"])).rejects.toThrow("Unexpected normal editor input");
});
