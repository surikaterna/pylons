import { expect, test } from "bun:test";
import type { ParsedResolvedPlan, Result } from "@pylons/contracts";
import { Coordinator } from "../src/coordinator.js";
import { createObservation } from "../src/observation.js";
import { preparePlan } from "../src/reconciliation.js";
import type { RuntimeServices } from "../src/types.js";
import { createVersionOwnership } from "../src/versionownership.js";
import { capability, extension, plan, signal, TestClock } from "./fixtures.js";

const transient = { capabilityId: "transient", contractVersion: "opaque" };
const base = { id: "base", entries: [extension()] };
const removable = { id: "removable", entries: [extension("entry", [], [transient])] };
const ok = { success: true, data: undefined } satisfies Result<undefined, never>;

function countingLoader(cleaned: string[]): RuntimeServices["loader"] {
  return {
    async load({ extension }) {
      return {
        success: true,
        data: {
          async activate({ generation, providers }) {
            for (const offered of extension.provides) providers.register(offered, { invoke: async () => ({ success: true, data: null }) });
            return {
              success: true,
              data: {
                async cleanup() {
                  cleaned.push(generation.generationId);
                  return ok;
                },
              },
            };
          },
        },
      };
    },
  };
}

function fixture() {
  const cleaned: string[] = [];
  const clock = new TestClock();
  const options: RuntimeServices = {
    context: { authorizationId: "verified" },
    host: "server",
    hostContractVersion: "opaque",
    loader: countingLoader(cleaned),
    observer: { observe: () => {} },
    diagnostics: { write: () => {} },
    clock,
    bounds: { policy: 100, load: 100, activation: 100, replacement: 100, cleanup: 100 },
    supportedContributionKinds: [],
    securityStartupCapabilities: [],
    hostCapabilities: [],
    versionOwnership: createVersionOwnership(),
  };
  const observation = createObservation(options);
  const coordinator = new Coordinator(options, observation);
  return {
    coordinator,
    cleaned,
    clock,
    async apply(data: ParsedResolvedPlan) {
      const prepared = await preparePlan({ data, evaluate: async () => ({ kind: "allow" }) }, options, observation, signal());
      if (prepared.kind !== "value") throw new Error(`Unexpected preparation: ${prepared.kind}`);
      expect(await coordinator.apply(prepared.value, () => true)).toBe(true);
    },
  };
}

test("absent generations leave the coordinator lookup after churn; re-add is fresh without restarting a sibling", async () => {
  const { apply, coordinator, cleaned, clock } = fixture();
  await apply(plan([base, removable], "initial"));
  const sibling = coordinator.resolve(capability);
  const retired = coordinator.resolve(transient);
  if (!sibling || !retired) throw new Error("Missing test generation");
  expect(await sibling.demand(signal())).toEqual(ok);
  expect(await retired.demand(signal())).toEqual(ok);
  await apply(plan([base], "remove"));
  expect(coordinator.owned(retired)).toBe(false);
  expect(cleaned).toEqual([retired.snapshot().generation.generationId]);
  for (let index = 0; index < 12; index++) {
    await apply(plan([base, { id: `churn-${index}` }], `add-${index}`));
    expect(coordinator.snapshots()).toHaveLength(2);
    expect(coordinator.generations.size).toBe(2);
    await apply(plan([base], `remove-${index}`));
    expect(coordinator.snapshots()).toHaveLength(1);
    expect([...coordinator.generations.values()]).toEqual([sibling]);
  }
  await apply(plan([base, removable], "re-add"));
  const readded = coordinator.resolve(transient);
  expect(readded?.snapshot().generation.generationId).not.toBe(retired.snapshot().generation.generationId);
  expect(await readded?.demand(signal())).toEqual(ok);
  expect(coordinator.resolve(capability)).toBe(sibling);
  expect(sibling.ready()).toBe(true);
  expect(cleaned).toHaveLength(1);
  expect(await coordinator.shutdown(() => () => {}, false)).toEqual(ok);
  expect(clock.pending).toBe(0);
});

test("evicting a selection does not release its evaluated binding reservation", async () => {
  const { apply, coordinator } = fixture();
  await apply(plan([removable], "original"));
  expect(await coordinator.resolve(transient)?.demand(signal())).toEqual(ok);
  await apply(plan([], "remove"));
  expect(coordinator.generations.size).toBe(0);
  await apply(plan([{ ...removable, locator: "https://fixture.invalid/other" }], "conflict"));
  expect(await coordinator.resolve(transient)?.demand(signal())).toEqual({ success: false, error: { code: "restart-required" } });
  expect(coordinator.snapshots()).toMatchObject([{ state: "restart-required" }]);
  expect(await coordinator.shutdown(() => () => {}, false)).toEqual(ok);
});
