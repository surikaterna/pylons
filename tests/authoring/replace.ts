import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";
import type { generate } from "../../packages/authoring/src/index.js";
import { buildBytes, fixture, materialize } from "./artifacts.js";
import { approve, host, importFactory, ready } from "./runtime.js";

assert.match(process.cwd(), /^\/var\/tmp\/pylons-authoring\.\w+\/(consumer|elsewhere\/unrelated\/repeat)$/);
const mode = process.argv[2];
const compiler = "@pylons/authoring/compiler";
const packed: typeof import("../../packages/authoring/src/index.js") = await import(compiler);
type Generated = ReturnType<typeof generate>;
const artifacts = new Map<string, Buffer>();
const pins = new Map<string, string>();

async function build(unit: Generated["units"][number], root: string, text: string) {
  const bytes = await buildBytes(unit, materialize(unit, root, text), true);
  const digest = Bun.SHA256.hash(bytes, "hex");
  artifacts.set(digest, bytes);
  return digest;
}

function developmentPlan(generated: Generated, revision: string) {
  const { definition } = generated;
  const bindings = approve(generated, pins);
  // M4: executable ownership is permanent. Give each development artifact its own plugin identity.
  const slots = bindings.map((binding) => {
    const extension = definition.extensions.find(({ id }) => id === binding.extensionId);
    assert(extension);
    const digest = binding.integrity.digest;
    const ref = { pluginId: `refresh-${digest}`, definitionVersion: definition.identity.definitionVersion };
    const operator = { ...binding, artifactVersion: digest, locator: `https://fixture.invalid/${digest}.js` };
    return {
      definition: { ...definition, identity: { ...definition.identity, ...ref }, extensions: [extension] },
      installation: { definition: ref, enabled: true, selectedExtensions: [extension.id], operatorBindings: [operator] },
      config: { schemaVersion: 2, revision, definition: ref, values: {} } as const,
    };
  });
  const parsed = parseResolvedPlan({
    schemaVersion: 3,
    provenance: { sourceId: "local", revision, authorizationId: "local-operator" },
    inventory: { schemaVersion: 3, revision, installations: slots.map((slot) => slot.installation) },
    definitions: slots.map((slot) => slot.definition),
    configs: slots.map((slot) => slot.config),
  } satisfies ResolvedPlan);
  assert(parsed.success);
  return parsed.data;
}

function edit(text: string) {
  writeFileSync("author/shade.ts", text);
  return packed.generate(resolve("author/plugin.ts"));
}

mkdirSync("author");
writeFileSync("author/plugin.ts", fixture.entry);
writeFileSync("author/zero.ts", fixture.zero);
const initial = edit(fixture.shade);
const entry = resolve("author/plugin.ts");
const client = mode ? packed.generateWithClients(entry).clients[0] : undefined;
const call = mode && client ? await (await import("./callers.js")).compare(client.source, mode) : undefined;
assert.equal(Boolean(call), Boolean(mode));
for (const unit of initial.units) pins.set(unit.binding.artifactKey, await build(unit, `first-${unit.binding.extensionId}`, fixture.shade));
let current = developmentPlan(initial, "first");
let activeText = fixture.shade;
const loads: string[] = [];
const cleanups: string[] = [];
const runtime = host(
  () => current,
  loads,
  cleanups,
  async (binding) => {
    const bytes = artifacts.get(binding.integrity.digest);
    assert(bytes);
    return importFactory(binding, bytes);
  },
);
const cancellation = fromAbortSignal(new AbortController().signal);
const [dark, zero] = initial.bindings;
assert(dark && zero);
const target = dark.capability;
async function invoke(value = 7, token = cancellation) {
  const context = { cancellation: token };
  if (!call) return runtime.invoke(target, { value }, context);
  let attempts = 0;
  const port: Pick<typeof runtime, "invoke"> = {
    invoke(capability, input, request) {
      assert.equal(++attempts, 1);
      assert.deepEqual(capability, target);
      assert.deepEqual(input, { value });
      assert.equal(request, context);
      return runtime.invoke(capability, input, request);
    },
  };
  const result = await call(port, context, { value });
  assert.equal(attempts, 1);
  return result;
}
const incumbent = { success: true, data: { score: 14 } };
const unavailable = { success: false, error: { code: "unavailable" } };
const cancelled = { success: false, error: { code: "cancelled" } };
const edited = fixture.shade.replace("value * 2", "value * 3");

async function save(text: string) {
  const next = edit(text);
  assert.deepEqual(next.definition, initial.definition);
  assert.deepEqual(next.bindings, initial.bindings);
  assert.deepEqual(next.units[1], initial.units[1]);
  const unit = next.units[0];
  const original = initial.units[0];
  assert(unit && original);
  // The generated entry includes the checked input and result predicates; only handler text may vary.
  if (unit.sources[unit.entry] !== original.sources[original.entry]) throw Error("incompatible signature");
  assert.equal(unit.sources["./shade.ts"], text);
  if (text === activeText) return false;
  if (client) assert.deepEqual(packed.generateWithClients(entry).clients[0], client);
  const digest = await build(unit, "edited-dark", text);
  assert.notEqual(digest, pins.get("palette.dark"));
  pins.set("palette.dark", digest);
  current = developmentPlan(next, "edited");
  assert((await runtime.apply(current)).success);
  assert.deepEqual(await invoke(), unavailable);
  assert((await runtime.demand(target, cancellation)).success);
  activeText = text;
  return true;
}

let dispatches = 0;
Object.defineProperty(globalThis, "paletteDispatch", { configurable: true, set: () => dispatches++ });

async function held(action: "edit" | "abort" | "revoke") {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const before = dispatches;
  const controller = new AbortController();
  Object.defineProperty(globalThis, "paletteGate", {
    configurable: true,
    get() {
      entered.resolve();
      return gate.promise;
    },
  });
  try {
    const pending = invoke(-4, fromAbortSignal(controller.signal));
    await Promise.race([entered.promise, pending.then(() => assert.fail("old handler never entered"))]);
    if (action === "edit") assert(await save(edited));
    if (action === "abort") controller.abort();
    const revoked = action === "revoke" ? runtime.revoke() : undefined;
    gate.resolve();
    const result = await pending;
    assert(!result.success && (result.error.code === "cancelled" || result.error.code === "unavailable"));
    if (action === "abort") assert.deepEqual(result, cancelled);
    if (revoked) assert((await revoked).success);
    assert.equal(dispatches, before + 1);
  } finally {
    gate.resolve();
    Reflect.deleteProperty(globalThis, "paletteGate");
  }
}

async function afterEdit() {
  const before = dispatches;
  const result = await invoke();
  assert.deepEqual(result, { success: true, data: { score: 21 } });
  assert(result.success && Object.isFrozen(result.data));
  assert.equal(dispatches, before + 1);
  await held("abort");
  assert.deepEqual(await invoke(7, fromAbortSignal(AbortSignal.abort())), cancelled);
  const invalid = await runtime.invoke(target, { value: "7" }, { cancellation });
  assert.deepEqual(invalid, { success: false, error: { code: "invalid-input" } });
  assert.equal(dispatches, before + 2);
}

try {
  assert((await runtime.apply(current)).success);
  assert((await runtime.startup()).success);
  const stable = ready(runtime, "zero");
  assert.deepEqual(await invoke(), unavailable);
  assert.deepEqual(loads, ["palette.zero"]);
  assert.equal(dispatches, 0);
  assert((await runtime.demand(target, cancellation)).success);
  const old = ready(runtime, "dark");
  assert.deepEqual(await invoke(), incumbent);
  const first = current;
  await assert.rejects(save(`${fixture.shade} }`), /shade\.ts:\d+:\d+/);
  assert.deepEqual(await invoke(), incumbent);
  await assert.rejects(save(fixture.shade.replace("value: number", "value: number; extra: boolean")), /incompatible signature/);
  assert.deepEqual(await invoke(), incumbent);
  assert.equal(await save(fixture.shade), false);
  assert.equal(current, first);
  assert.equal(ready(runtime, "dark"), old);
  assert.deepEqual(cleanups, []);
  assert.equal(dispatches, 3);
  await held("edit");
  await afterEdit();
  const fresh = ready(runtime, "dark");
  assert.notEqual(fresh, old);
  assert.equal(await save(edited), false);
  assert.equal(ready(runtime, "dark"), fresh);
  assert.deepEqual(cleanups, [old]);
  assert.equal(ready(runtime, "zero"), stable);
  assert.deepEqual(await runtime.invoke(zero.capability, null, { cancellation }), { success: true, data: 0 });
  assert.deepEqual(loads, ["palette.zero", "palette.dark", "palette.dark"]);
  if (mode) {
    await held("revoke");
    const before = dispatches;
    assert.deepEqual(await invoke(), unavailable);
    assert.equal(dispatches, before);
    assert.deepEqual([...cleanups].sort(), [old, fresh, stable].sort());
  }
  assert((await runtime.shutdown()).success);
  assert.deepEqual(await invoke(), cancelled);
  assert.deepEqual(cleanups.sort(), [old, fresh, stable].sort());
  console.log(mode ?? "invoke", "packed edit 14 -> 21, rejected saves, no-op, pending retirement, cancellation, stable startup and cleanup passed");
} finally {
  assert((await runtime.shutdown()).success);
  Reflect.deleteProperty(globalThis, "paletteDispatch");
}
