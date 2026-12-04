import { expect, test } from "bun:test";
import type { ActivationContext, PlanSource, ResourceOwnership, Result } from "@pylons/contracts";
import type { InvocationAuthority } from "../src/types.js";
import { capability, deferred, extension, flush, harness, plan, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };

function hostFixture() {
  const grant = "fixture-host-grant";
  const sibling = "fixture-sibling-configuration";
  const initial = plan(
    [
      { id: "base", entries: [extension()] },
      { id: "sibling", values: sibling },
    ],
    "r1",
    grant,
  );
  const source = { marker: "fixture-host-source", read: async (): ReturnType<PlanSource["read"]> => ({ success: true, data: initial }) };
  const authority = { marker: "fixture-host-authority", authorize: async (): ReturnType<InvocationAuthority["authorize"]> => ({ kind: "allow" }) };
  return { initial, source, authority, markers: [grant, sibling, source.marker, authority.marker] };
}

function expectOpaque(resources: ResourceOwnership, markers: readonly string[]): void {
  const serialized = JSON.stringify(resources);
  for (const marker of markers) expect(serialized).not.toContain(marker);
  expect(Reflect.ownKeys(resources)).toEqual([]);
  expect(Reflect.ownKeys({ ...resources })).toEqual([]);
  for (const key of ["owner", "clock", "duration", "failed", "resources", "closed", "clean"]) expect(Reflect.has(resources, key)).toBe(false);
}

test("the activation resource port hides host state and joins owned cleanup", async () => {
  const { initial, source, authority, markers } = hostFixture();
  const activated = deferred<ActivationContext>();
  const release = deferred<typeof ok>();
  let cleanups = 0;
  const owned = {
    cleanup() {
      cleanups++;
      return release.promise;
    },
  };
  const { runtime, clock } = harness(
    initial,
    {
      async activate(context) {
        context.providers.register(capability, { invoke: async () => ({ success: true, data: null }) });
        activated.resolve(context);
        return { success: true, data: { cleanup: async () => ok } };
      },
    },
    { source, authority },
  );
  expect(await runtime.refresh()).toEqual(ok);
  expect(await runtime.demand(capability, signal())).toEqual(ok);
  const { resources } = await activated.promise;
  resources.own(owned);
  resources.own(owned);
  expectOpaque(resources, markers);
  let finished = false;
  const shutdown = runtime.shutdown();
  void shutdown.then(() => {
    finished = true;
  });
  await flush();
  expect(cleanups).toBe(1);
  expect(finished).toBe(false);
  release.resolve(ok);
  expect(await shutdown).toEqual(ok);
  expect(clock.pending).toBe(0);
});
