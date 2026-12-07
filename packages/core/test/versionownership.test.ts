import { expect, test } from "bun:test";
import { createVersionOwnership } from "../src/versionownership.js";
import { capability, extension, harness, plan, signal } from "./fixtures.js";

test("shared process ownership permits the same version across runtimes but rejects conflicts before load", async () => {
  const versionOwnership = createVersionOwnership();
  const initial = plan();
  const a = harness(initial, {}, { versionOwnership });
  const b = harness(initial, {}, { versionOwnership });
  await Promise.all([a.runtime.apply(initial), b.runtime.apply(initial)]);
  expect((await a.runtime.demand(capability, signal())).success).toBe(true);
  expect((await b.runtime.demand(capability, signal())).success).toBe(true);
  expect(a.counts().activations).toBe(1);
  expect(b.counts().activations).toBe(1);
  await Promise.all([a.runtime.shutdown(), b.runtime.shutdown()]);
  const v2 = plan([{ id: "base", version: "v2", entries: [extension()] }]);
  const conflict = harness(v2, {}, { versionOwnership });
  await conflict.runtime.apply(v2);
  expect((await conflict.runtime.demand(capability, signal())).success).toBe(false);
  expect(conflict.counts().loads).toBe(0);
  expect(conflict.runtime.snapshots()[0]?.state).toBe("restart-required");
  await conflict.runtime.shutdown();
});

test("shared ownership keys the complete approval, not object member order", () => {
  const original = plan().inventory.installations[0];
  const binding = original?.operatorBindings[0];
  if (!binding || !original) throw new Error("missing fixture binding");
  const owner = createVersionOwnership();
  const base = { definition: original.definition, extensionId: binding.extensionId, host: "server" } satisfies Omit<
    Parameters<typeof owner.reserve>[0],
    "binding"
  >;
  const { loaderId, integrity, ...rest } = binding;
  expect(owner.reserve({ ...base, binding })).toBe(true);
  expect(owner.reserve({ ...base, binding: { loaderId, integrity: { digest: integrity.digest, algorithm: integrity.algorithm }, ...rest } })).toBe(true);
  expect(owner.reserve({ ...base, binding: { ...binding, integrity: { ...integrity, digest: "b".repeat(64) } } })).toBe(false);
});
