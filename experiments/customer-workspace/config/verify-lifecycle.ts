import { deepStrictEqual, equal, notEqual, ok, rejects } from "node:assert/strict";
import type { ConfigReplacement, Generation, RuntimeState } from "@pylons/contracts";
import { CancellationSource } from "../../../packages/core/src/cancellation.ts";
import { managed, personal } from "./hosts.ts";
import { capability, definition } from "./plan.ts";
import { harness } from "./runtime.ts";

type Host = ReturnType<typeof harness>;
const cancellation = new CancellationSource();
const lookup = { id: "customer" };
const { pluginId, definitionVersion } = definition.identity;
const ref = { pluginId, definitionVersion };
const metadata = [{ ...ref, contributions: definition.contributions }];
const local = personal(definition, "owner", "user");
const peer = harness(managed(definition, "admin").read);
const entered = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
let fault: ConfigReplacement | undefined;
const subject = harness(local.read, async () => {
  if (fault) return fault;
  entered.resolve();
  await release.promise;
  return undefined;
});

function state(generation: Generation, value: RuntimeState) {
  return { kind: "state-changed", snapshot: { generation, extensionId: "records", state: value } };
}

function provider(generation: Generation, ready: boolean) {
  return { kind: "provider-changed", generation, capability, ready };
}

// Compare whole public records, including nested fields, rather than searching for particular secret strings.
function view(host: Host, generation: Generation, value: RuntimeState, visible = true) {
  deepStrictEqual(host.runtime.snapshots(), [state(generation, value).snapshot]);
  deepStrictEqual(host.runtime.metadata(), visible ? metadata : []);
  deepStrictEqual(host.diagnostics, []);
  deepStrictEqual(host.events, []);
}

function drain(host: Host, ...expected: unknown[]) {
  deepStrictEqual(host.events.splice(0), expected);
}

async function serve(host: Host, name: string) {
  deepStrictEqual(await host.host.open("details", lookup, cancellation), { ...lookup, name });
}

async function activate(host: Host, generationId: string, name: string) {
  const desiredRevision = await host.publish();
  const cold = { definition: ref, generationId, desiredRevision };
  ok((await host.runtime.startup()).success);
  drain(host, state(cold, "blocked"));
  view(host, cold, "blocked");
  deepStrictEqual(host.trace.splice(0), ["apply"]);
  const ready = { ...cold, appliedRevision: desiredRevision };
  await serve(host, name);
  drain(host, state(cold, "loading"), state(cold, "activating"), state(ready, "ready"), provider(ready, true));
  deepStrictEqual(host.trace.splice(0), ["load", "start customers.records", "invoke customers.records"]);
  view(host, ready, "ready");
  return ready;
}

async function isolated() {
  await serve(peer, "A");
  view(peer, peerGeneration, "ready");
  deepStrictEqual(peer.trace.splice(0), ["invoke customers.records"]);
}

async function unavailable() {
  const denied = { success: false, error: { code: "unavailable" } };
  deepStrictEqual(await subject.runtime.invoke(capability, lookup, { cancellation }), denied);
  deepStrictEqual(await subject.runtime.demand(capability, cancellation), denied);
  await rejects(subject.host.open("details", lookup, cancellation), (error: unknown) => {
    deepStrictEqual(error, Error("missing view target"));
    return true;
  });
  deepStrictEqual(subject.trace, []);
  await isolated();
}

async function pending(before: Generation) {
  const result = subject.publish(() => local.edit("user", "user", { nameLimit: 3 }));
  try {
    equal(await Promise.race([entered.promise, result]), undefined);
    deepStrictEqual(subject.trace.splice(0), ["apply", "replace"]);
    view(subject, before, "ready", false);
    await unavailable();
  } finally {
    release.resolve();
    await result;
  }
  const revision = await result;
  notEqual(revision, before.desiredRevision);
  const after = { ...before, desiredRevision: revision, appliedRevision: revision };
  drain(subject, state(after, "ready"));
  await serve(subject, "Ada");
  deepStrictEqual(subject.trace.splice(0), ["invoke customers.records"]);
  view(subject, after, "ready");
  await isolated();
  return after;
}

async function withdraw(before: Generation, edit: () => void, terminal: "failed" | "restart-required") {
  const desiredRevision = await subject.publish(edit);
  notEqual(desiredRevision, before.desiredRevision);
  const after = { ...before, desiredRevision };
  drain(subject, provider(after, false), state(after, terminal));
  const code = terminal === "failed" ? "activation-failed" : "restart-required";
  deepStrictEqual(subject.diagnostics.splice(0), [{ level: "warn", code }]);
  deepStrictEqual(subject.trace.splice(0), ["apply", "replace", "stop customers.records"]);
  view(subject, after, terminal, false);
  await unavailable();
  return after;
}

async function failure(before: Generation, injected: ConfigReplacement, limit: number, next: string, name: string) {
  fault = injected;
  const failed = await withdraw(before, () => local.edit("user", "user", { nameLimit: limit }), "failed");
  fault = undefined;
  local.edit("user", "user", { nameLimit: name.length });
  const recovered = await activate(subject, next, name);
  notEqual(recovered.desiredRevision, failed.desiredRevision);
  notEqual(recovered.generationId, before.generationId);
  await isolated();
  return recovered;
}

async function shutdown(host: Host, generation: Generation, live: boolean) {
  ok((await host.host.close()).success);
  drain(host, ...(live ? [provider(generation, false)] : []), state(generation, "stopped"));
  deepStrictEqual(host.trace, live ? ["stop customers.records"] : []);
  view(host, generation, "stopped", false);
}

async function restart(before: Generation) {
  const stopped = await withdraw(before, () => local.edit("owner", "workspace", { nameStyle: "initials" }), "restart-required");
  const desiredRevision = await subject.publish();
  notEqual(desiredRevision, stopped.desiredRevision);
  const reapplied = { ...stopped, desiredRevision };
  deepStrictEqual(subject.trace.splice(0), ["apply"]);
  view(subject, reapplied, "restart-required", false);
  await unavailable();
  await shutdown(subject, reapplied, false);
  await isolated();
  const fresh = harness(local.read);
  try {
    const recovered = await activate(fresh, "1", "A");
    await isolated();
    await shutdown(fresh, recovered, true);
  } finally {
    await fresh.host.close();
  }
}

local.edit("user", "user", { nameLimit: 2 });
const peerGeneration = await activate(peer, "1", "A");
try {
  const changed = await pending(await activate(subject, "1", "Ad"));
  const corrected = await failure(changed, { kind: "failed", code: "replacement-failed" }, 93, "2", "Ad");
  const recovered = await failure(corrected, { kind: "applied", appliedRevision: corrected.desiredRevision }, 97, "3", "Ada");
  await restart(recovered);
  await isolated();
  await shutdown(peer, peerGeneration, true);
} finally {
  await Promise.all([subject.host.close(), peer.host.close()]);
}
