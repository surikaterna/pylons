import { deepStrictEqual, equal, ok, rejects } from "node:assert/strict";
import type { Cancellation } from "@pylons/contracts";
import { artifacts, definition } from "./generated.ts";
import { workspace } from "./host.ts";
import { install } from "./operator.ts";
import { evaluated } from "./trace.ts";

function token({ signal }: AbortController): Cancellation {
  return {
    get cancelled() {
      return signal.aborted;
    },
    onCancel(listener) {
      const cancel = () => listener();
      signal.addEventListener("abort", cancel);
      return { dispose: () => signal.removeEventListener("abort", cancel) };
    },
  };
}

const active = token(new AbortController());
const lookup = { id: "1" };
const rename = { ...lookup, name: " Grace ", expectedRevision: 1 };
const intents = new Map([
  ["inspect-customer", ["details"]],
  ["inspect-any", ["details", "history"]],
]);

async function discovery(host: ReturnType<typeof workspace>) {
  deepStrictEqual(
    host.list().map((item) => item.id),
    ["details", "history", "ink", "rename"],
  );
  deepStrictEqual(host.theme("ink"), { tokens: { surface: "#ffffff", foreground: "#172033", accent: "#2648ad" } });
  deepStrictEqual(host.resolve("inspect-customer"), { kind: "resolved", id: "details" });
  deepStrictEqual(host.resolve("unknown"), { kind: "unresolved" });
  deepStrictEqual(host.resolve("inspect-any"), { kind: "ambiguous" });
  await rejects(host.action("details", rename, active), /missing action/);
  await rejects(host.open("unknown", lookup, active), /missing view/);
  await rejects(host.action("rename", { ...rename, expectedRevision: -1 }, active), /invalid input/);
  await rejects(host.open("details", { id: 2 }, active), /invalid input/);
  const cancelled = new AbortController();
  cancelled.abort();
  await rejects(host.open("history", lookup, token(cancelled)), /unavailable/);
}

async function lifecycle() {
  const trace: string[] = [];
  const runtime = await install(definition, artifacts, trace);
  const host = workspace(runtime, { intents });
  await discovery(host);
  equal(trace.length, 0);
  equal(evaluated.length, 0);
  ok((await runtime.startup()).success);
  deepStrictEqual(trace, ["load customers.warmup", "start customers.warmup"]);
  deepStrictEqual(evaluated, ["customers.warmup"]);
  const expected = [...trace];
  for (const id of ["1", "2"]) {
    deepStrictEqual(await host.open("details", { id }, active), { id, name: "Ada" });
    if (id === "1") expected.push("load customers.records", "start customers.records");
    expected.push("invoke customers.records");
    deepStrictEqual(trace, expected);
    deepStrictEqual(evaluated, ["customers.warmup", "customers.records"]);
  }
  deepStrictEqual(await host.open("history", lookup, active), [{ revision: 1, name: "Ada" }]);
  expected.push("load customers.historyRecords", "start customers.historyRecords", "invoke customers.historyRecords");
  deepStrictEqual(trace, expected);
  deepStrictEqual(evaluated, ["customers.warmup", "customers.records", "customers.historyRecords"]);
  const target = definition.extensions.find((item) => item.id === "records")?.provides[0];
  ok(target);
  // Bypass the host's input check to exercise the generated provider boundary.
  deepStrictEqual(await runtime.invoke(target, null, { cancellation: active }), { success: false, error: { code: "invalid-input" } });
  deepStrictEqual(await host.action("rename", rename, active), { proposedName: "Grace" });
  expected.push("load customers.rename", "start customers.rename", "invoke customers.rename");
  deepStrictEqual(trace, expected);
  deepStrictEqual(evaluated, ["customers.warmup", "customers.records", "customers.historyRecords", "customers.rename"]);
  ok((await host.close()).success);
  deepStrictEqual(trace.slice(expected.length).sort(), evaluated.map((key) => `stop ${key}`).sort());
}

async function denied() {
  const trace: string[] = [];
  const host = workspace(await install(definition, artifacts, trace, "rename"));
  await rejects(host.action("rename", rename, active), /unavailable/);
  ok((await host.close()).success);
  deepStrictEqual(trace, ["admission-denied"]);
  deepStrictEqual(evaluated, []);
}

async function fence(revoke: boolean) {
  const trace: string[] = [];
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const controller = new AbortController();
  const host = workspace(await install(definition, artifacts, trace), {
    beforePublish() {
      arrived.resolve();
      return release.promise;
    },
  });
  const pending = host.open("details", lookup, token(controller));
  await arrived.promise;
  if (revoke) ok((await host.close(true)).success);
  else controller.abort();
  release.resolve();
  await rejects(pending, /stale result/);
  if (!revoke) ok((await host.close()).success);
  await rejects(host.open("history", lookup, active), /missing view/);
  deepStrictEqual(trace, ["load customers.records", "start customers.records", "invoke customers.records", "stop customers.records"]);
}

async function retirement(mode: "revoke" | "shutdown" | "sibling" | "replace") {
  const trace: string[] = [];
  const runtime = await install(definition, artifacts, trace);
  const host = workspace(runtime, {
    async beforePublish() {
      if (mode === "sibling") ok((await workspace(runtime).close(true)).success);
      else if (mode === "shutdown") ok((await runtime.shutdown()).success);
      else ok((await runtime.revoke()).success);
      deepStrictEqual(runtime.metadata(), []);
      deepStrictEqual(trace, ["load customers.rename", "start customers.rename", "invoke customers.rename", "stop customers.rename"]);
      if (mode === "replace") {
        ok((await runtime.reapply()).success);
        deepStrictEqual(await workspace(runtime).action("rename", rename, active), { proposedName: "Grace" });
      }
    },
  });
  await rejects(host.action("rename", rename, active), /stale result/);
  ok((await runtime.shutdown()).success);
}

await denied();
await lifecycle();
await fence(false);
await fence(true);
await retirement("revoke");
await retirement("shutdown");
await retirement("sibling");
await retirement("replace");
console.log("RC2 local discovery, demand, dispatch, denial, cancellation, revocation and cleanup passed");
