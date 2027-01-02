import { deepStrictEqual, equal, notEqual, ok, rejects, throws } from "node:assert/strict";
import { type Installation, isParsedResolvedPlan, parseResolvedPlan, type ResolvedPlan } from "../../../packages/contracts/src/index.ts";
import { CancellationSource } from "../../../packages/core/src/cancellation.ts";
import { managed, personal } from "./hosts.ts";
import { admit, definition, frame } from "./plan.ts";
import { harness } from "./runtime.ts";

const local = personal(definition, "owner", "user");
const controlled = managed(definition, "admin");
const active = new CancellationSource();
const lookup = { id: "customer" };
type Host = ReturnType<typeof harness>;

function ingress() {
  const raw = frame(local.read());
  ok(isParsedResolvedPlan(admit(raw)));
  const [config] = raw.configs;
  const [install] = raw.inventory.installations;
  const binding = install?.operatorBindings[0];
  ok(config && install && binding);
  for (const change of [{ revision: "wrong" }, { definition: { ...config.definition, definitionVersion: "other" } }]) {
    throws(() => admit({ ...raw, configs: [{ ...config, ...change }] }), /^Error: Invalid Customer plan$/);
  }
  throws(() => admit({ ...raw, definitions: [{ ...definition, contributions: [] }] }), /^Error: Unapproved Customer plan$/);
  for (const change of [
    { artifactVersion: "local-2" },
    { locator: "memory:other" },
    { loaderId: "other" },
    { integrity: { ...binding.integrity, digest: "a".repeat(64) } },
  ]) {
    const altered: Installation = { ...install, operatorBindings: [{ ...binding, ...change }] };
    const candidate: ResolvedPlan = { ...raw, inventory: { ...raw.inventory, installations: [altered] } };
    ok(parseResolvedPlan(candidate).success);
    throws(() => admit(candidate), /^Error: Unapproved Customer plan$/);
  }
}

async function check(host: Host, desired: string, applied: string, name: string, generationId?: string) {
  deepStrictEqual(await host.host.open("details", lookup, active), { ...lookup, name });
  const snapshots = host.runtime.snapshots();
  equal(snapshots.length, 1);
  const [snapshot] = snapshots;
  ok(snapshot);
  equal(snapshot.extensionId, "records");
  equal(snapshot.state, "ready");
  equal(snapshot.generation.desiredRevision, desired);
  equal(snapshot.generation.appliedRevision, applied);
  if (generationId !== undefined) equal(snapshot.generation.generationId, generationId);
  const { pluginId, definitionVersion } = definition.identity;
  deepStrictEqual(host.runtime.metadata(), [{ pluginId, definitionVersion, contributions: definition.contributions }]);
  deepStrictEqual(host.diagnostics, []);
  return snapshot.generation.generationId;
}

async function updates(host: Host, first: string, generation: string) {
  const initial = host.trace.length;
  const same = await host.publish(() => local.edit("owner", "workspace", { nameLimit: 37 }));
  notEqual(first, same);
  await check(host, same, first, "Ad", generation);
  deepStrictEqual(host.trace.slice(initial), ["apply", "invoke customers.records"]);
  const before = [...host.trace];
  await rejects(
    host.publish(() => local.edit("user", "user", { nameLimit: "private-invalid" })),
    /^Error: Invalid Customer configuration$/,
  );
  deepStrictEqual(host.trace, before);
  const changed = await host.publish(() => local.edit("user", "user", { nameLimit: 3 }));
  notEqual(changed, same);
  await check(host, changed, changed, "Ada", generation);
  deepStrictEqual(host.trace.slice(before.length), ["apply", "replace", "invoke customers.records"]);
}

async function lifecycle(personalHost: Host, managedHost: Host) {
  const [first, second] = await Promise.all([personalHost.publish(), managedHost.publish()]);
  notEqual(first, second);
  for (const host of [personalHost, managedHost]) {
    ok((await host.runtime.startup()).success);
    await rejects(host.host.open("details", { id: 1 }, active), /invalid input/);
    deepStrictEqual(host.trace, ["apply"]);
  }
  const [one, two] = await Promise.all([check(personalHost, first, first, "Ad"), check(managedHost, second, second, "A")]);
  const cold = ["apply", "load", "start customers.records", "invoke customers.records"];
  deepStrictEqual(personalHost.trace, cold);
  deepStrictEqual(managedHost.trace, cold);
  await updates(personalHost, first, one);
  await check(managedHost, second, second, "A", two);
  deepStrictEqual(managedHost.trace, [...cold, "invoke customers.records"]);
}

ingress();
local.edit("user", "user", { nameLimit: 2 });
const hosts = [harness(local.read), harness(controlled.read)] as const;
try {
  await lifecycle(...hosts);
} finally {
  const closed = await Promise.all(hosts.map(({ host }) => host.close()));
  ok(closed.every((result) => result.success));
}
for (const host of hosts) equal(host.trace.at(-1), "stop customers.records");
