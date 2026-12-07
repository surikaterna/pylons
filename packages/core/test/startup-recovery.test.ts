import { expect, test } from "bun:test";
import { capability, deferred, extension, harness, plan, request, signal } from "./fixtures.js";

test("pending and failed recovery after revoke cannot reopen startup or demand", async () => {
  const plugins = [{ id: "base", entries: [{ ...extension(), activation: { kind: "startup" } }] }] satisfies Parameters<typeof plan>[0];
  const initial = plan(plugins);
  const refused = plan(plugins, "unavailable");
  const entered = deferred<void>();
  const release = deferred<void>();
  const { runtime, counts, clock } = harness(initial, {
    async policy({ selection }) {
      if (selection !== refused.inventory.installations[0]) return { kind: "allow" };
      entered.resolve();
      await release.promise;
      throw new Error("recovery-policy-unavailable");
    },
  });
  expect((await runtime.apply(initial)).success).toBe(true);
  expect((await runtime.startup()).success).toBe(true);
  expect((await runtime.invoke(capability, null, request())).success).toBe(true);
  const revoking = runtime.revoke();
  const recovery = runtime.apply(refused);
  expect((await revoking).success).toBe(true);
  await entered.promise;
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  expect((await runtime.demand(capability, signal())).success).toBe(false);
  expect((await runtime.startup()).success).toBe(false);
  release.resolve();
  expect(await recovery).toEqual({ success: false, error: { code: "unavailable" } });
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  expect((await runtime.startup()).success).toBe(false);
  expect(counts()).toMatchObject({ calls: 1, activations: 1 });
  expect(clock.pending).toBe(0);
  expect((await runtime.apply(plan(plugins, "recovered"))).success).toBe(true);
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
  expect((await runtime.startup()).success).toBe(true);
  expect((await runtime.invoke(capability, null, request())).success).toBe(true);
  expect(counts()).toMatchObject({ calls: 2, activations: 2 });
  await runtime.shutdown();
});
