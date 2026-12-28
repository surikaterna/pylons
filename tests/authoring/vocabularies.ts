import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Contribution, type ParsedResolvedPlan, parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import { createVersionOwnership } from "@pylons/core";
import { buildBytes, fixture, materialize } from "./artifacts.js";
import { approve, host, importFactory, plan, ready } from "./runtime.js";
import { discover, type Kind } from "./vocabulary-host.js";

assert.match(process.cwd(), /^\/var\/tmp\/pylons-authoring\.\w+\/consumer$/);
const compiler = "@pylons/authoring/compiler";
const packed: typeof import("../../packages/authoring/src/index.js") = await import(compiler);
const contributions = `[
  { id: "details", kind: "ghost:view", required: false, requires: ["dark"], metadata: { title: "Details" } },
  { id: "ranking", kind: "redemeine:projection", required: false, requires: ["dark"], metadata: { field: "score" } }
]`;

function capture() {
  mkdirSync("author");
  const path = resolve("author/plugin.ts");
  writeFileSync("author/shade.ts", fixture.shade);
  writeFileSync("author/zero.ts", fixture.zero);
  writeFileSync(path, fixture.entry);
  const bare = packed.generate(path);
  writeFileSync(path, fixture.entry.replace("[]", contributions));
  const enriched = packed.generate(path);
  rmSync("author", { recursive: true });
  assert.deepEqual(enriched, { ...bare, definition: { ...bare.definition, contributions: enriched.definition.contributions } });
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const delta = bytes(enriched.definition) - bytes(bare.definition);
  assert(delta > 0);
  console.log(`Definition JSON: ${bytes(bare.definition)} -> ${bytes(enriched.definition)} bytes (metadata +${delta})`);
  return enriched;
}

const generated = capture();
const pins = new Map<string, string>();
const artifacts = new Map<string, Buffer>();
for (const unit of generated.units) {
  const key = unit.binding.artifactKey;
  assert(key === "palette.dark" || key === "palette.zero");
  // Use the default proof's paths again, including for non-minified source banners.
  rmSync(key, { recursive: true });
  const file = materialize(unit);
  for (const minify of [false, true]) {
    const bytes = await buildBytes(unit, file, minify);
    assert.deepEqual(bytes, readFileSync(`out/${key}${minify ? ".min" : ""}.js`));
    if (minify) artifacts.set(key, bytes);
    console.log(`${key} ${minify ? "minified" : "raw"}: ${bytes.length} bytes (delta 0)`);
  }
  const artifact = artifacts.get(key);
  assert(artifact);
  pins.set(key, Bun.SHA256.hash(artifact, "hex"));
}
const bindings = approve(generated, pins);
const current = plan(generated, bindings, "1");
const ownership = createVersionOwnership();
const target = generated.bindings[0]?.capability;
assert(target);
assert.deepEqual(target, { capabilityId: "palette.dark", contractVersion: "1" });
let dispatched = 0;
Object.defineProperty(globalThis, "paletteDispatch", {
  configurable: true,
  set(arity) {
    assert.equal(arity, 1);
    dispatched++;
  },
});

function consumer(kind: Kind, selection = current, failLoad = false) {
  const loads: string[] = [];
  const cleanups: string[] = [];
  const counts = { demands: 0, invokes: 0, attempts: 0 };
  const outcomes: string[] = [];
  const active = () => selection;
  const loader = async (binding: (typeof bindings)[number]) => {
    counts.attempts++;
    if (failLoad) throw Error("load rejected");
    const bytes = artifacts.get(binding.artifactKey);
    assert(bytes);
    return importFactory(binding, bytes);
  };
  const core = host(active, loads, cleanups, loader, [kind], ownership);
  const runtime = {
    ...core,
    demand(...args: Parameters<typeof core.demand>) {
      counts.demands++;
      return core.demand(...args);
    },
    async invoke(...args: Parameters<typeof core.invoke>) {
      counts.invokes++;
      const result = await core.invoke(...args);
      outcomes.push(result.success ? "success" : result.error.code);
      return result;
    },
  };
  const find = () => discover(runtime, active, kind);
  return { runtime, loads, cleanups, counts, outcomes, find };
}

type Consumer = ReturnType<typeof consumer>;
function idle({ counts, loads }: Consumer) {
  assert.deepEqual(counts, { demands: 0, invokes: 0, attempts: 0 });
  assert.deepEqual(loads, []);
  assert.equal(dispatched, 0);
}

async function withdraw({ runtime, find }: Consumer, action: NonNullable<ReturnType<Consumer["find"]>>) {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  Object.defineProperty(globalThis, "paletteGate", {
    configurable: true,
    get() {
      entered.resolve();
      return gate.promise;
    },
  });
  try {
    const held = action(-4);
    await Promise.race([entered.promise, held.then(() => assert.fail("no held dispatch"))]);
    const retired = runtime.revoke();
    assert.deepEqual(runtime.metadata(), []);
    assert.equal(find(), undefined);
    assert.equal(await action(7), undefined);
    gate.resolve();
    assert.equal(await held, undefined);
    assert((await retired).success);
  } finally {
    gate.resolve();
    Reflect.deleteProperty(globalThis, "paletteGate");
  }
}

async function exercise(client: Consumer, expected: unknown) {
  const { runtime, loads, cleanups, counts, find } = client;
  const before = dispatched;
  const action = find();
  assert(action);
  assert.deepEqual(await action(7), expected);
  const first = ready(runtime, "dark");
  await withdraw(client, action);
  assert.match(client.outcomes.join(","), /^success,(cancelled|unavailable)$/);
  assert.deepEqual(cleanups, [first]);
  assert((await runtime.apply(current)).success);
  assert.equal(await action(7), undefined);
  assert.deepEqual(counts, { demands: 2, invokes: 2, attempts: 1 });
  assert.equal(dispatched, before + 2);
  const fresh = find();
  assert(fresh);
  assert.deepEqual(loads, ["palette.dark"]);
  assert.deepEqual(await fresh(7), expected);
  const second = ready(runtime, "dark");
  assert.notEqual(first, second);
  assert.equal(await action(7), undefined);
  assert.deepEqual(counts, { demands: 3, invokes: 3, attempts: 2 });
  assert.deepEqual(loads, ["palette.dark", "palette.dark"]);
  assert((await runtime.shutdown()).success);
  assert.deepEqual(cleanups, [first, second]);
  assert.equal(dispatched, before + 3);
}

async function positive() {
  const view = consumer("ghost:view");
  const projection = consumer("redemeine:projection");
  for (const [client, kind] of [
    [view, "ghost:view"],
    [projection, "redemeine:projection"],
  ] as const) {
    assert((await client.runtime.apply(current)).success);
    const metadata = client.runtime.metadata();
    assert.equal(metadata.length, 1);
    assert.deepEqual(
      metadata[0]?.contributions.map((entry) => entry.kind),
      [kind],
    );
    assert(client.find());
    idle(client);
  }
  await exercise(view, "Details: 14");
  await exercise(projection, { score: 14 });
}

function parse(value: ResolvedPlan) {
  const result = parseResolvedPlan(value);
  assert(result.success);
  return result.data;
}

function foreign(ambiguous: boolean) {
  const [definition] = current.definitions;
  const [installation] = current.inventory.installations;
  const [config] = current.configs;
  const [extension] = generated.definition.extensions;
  const [binding] = bindings;
  assert(definition && installation && config && extension && binding);
  const ref = { pluginId: "foreign", definitionVersion: "1.2.3" };
  const local = ambiguous ? installation : { ...installation, selectedExtensions: ["zero"], operatorBindings: bindings.slice(1) };
  const other = { ...installation, definition: ref, selectedExtensions: [extension.id], operatorBindings: [binding] };
  return parse({
    ...current,
    definitions: [definition, { ...definition, identity: { ...definition.identity, ...ref }, extensions: [extension], contributions: [] }],
    configs: [config, { ...config, definition: ref }],
    inventory: { ...current.inventory, installations: [local, other] },
  });
}

async function reject(selection: ParsedResolvedPlan, kind: Kind = "ghost:view", unsupported = false) {
  const client = consumer(kind, selection);
  const { runtime } = client;
  assert((await runtime.apply(selection)).success);
  if (unsupported) {
    assert.deepEqual(runtime.metadata(), []);
    assert.deepEqual(
      runtime.snapshots().map((item) => item.state),
      ["unsupported", "unsupported"],
    );
  } else {
    assert(runtime.metadata().some((entry) => entry.contributions.some((item) => item.kind === kind)));
  }
  assert.equal(client.find(), undefined);
  idle(client);
  assert((await runtime.shutdown()).success);
}

async function negatives() {
  const { definition } = generated;
  const [view, projection] = definition.contributions;
  assert(view && projection && target);
  const variant = (...contributions: Contribution[]) => plan({ ...generated, definition: { ...definition, contributions } }, bindings, "bad");
  await reject(variant(view, { ...projection, required: true }), "ghost:view", true);
  await reject(plan(generated, bindings.slice(1), "missing"));
  await reject(foreign(false));
  await reject(foreign(true));
  const [service, sibling] = definition.extensions;
  assert(service && sibling);
  const wrongVersion = { ...target, contractVersion: "2" };
  const wrong = { ...service, provides: [wrongVersion], activation: { kind: "demand-capability", capability: wrongVersion } } as const;
  for (const extension of [wrong, { ...service, hostContractVersion: "2" }, { ...service, activation: { kind: "startup" } } as const]) {
    await reject(plan({ ...generated, definition: { ...definition, extensions: [extension, sibling] } }, bindings, "wrong"));
  }
  const data = { title: "Details" };
  const requires = [target];
  const titled = (title: string) => variant({ ...view, metadata: { data: { title }, requires } });
  const limit = "😀".repeat(128);
  for (const title of ["\0", "a\u200bb", "a\ud800", "a\u2028b", "a\u2029b", "x".repeat(257), `${limit}x`]) {
    await reject(titled(title));
  }
  const selection = titled(limit);
  const boundary = consumer("ghost:view", selection);
  assert((await boundary.runtime.apply(selection)).success);
  assert(boundary.find());
  idle(boundary);
  assert((await boundary.runtime.shutdown()).success);
  for (const metadata of [
    null,
    { data },
    { data, requires, extra: true },
    { data, requires: [target, target] },
    { data, requires: [{ ...target, contractVersion: "2" }] },
    { data, requires: [{ ...target, capabilityId: "foreign.dark" }] },
    { data, requires: [{ ...target, capabilityId: "palette.zero" }] },
    { data: { title: 7 }, requires },
    { data: { title: " " }, requires },
    { data: { ...data, field: "score" }, requires },
  ])
    await reject(variant({ ...view, metadata }));
  await reject(variant({ ...projection, metadata: { data: { field: "other" }, requires } }), "redemeine:projection");
}

async function failedSelection() {
  const failed = consumer("ghost:view", current, true);
  assert((await failed.runtime.apply(current)).success);
  const action = failed.find();
  assert(action);
  assert.equal(await action(7), undefined);
  assert(failed.runtime.snapshots().some((item) => item.extensionId === "dark" && item.state === "failed"));
  assert.equal(failed.find(), undefined);
  assert.equal(await action(7), undefined);
  assert.deepEqual(failed.counts, { demands: 1, invokes: 0, attempts: 1 });
  assert.equal(dispatched, 0);
  assert((await failed.runtime.shutdown()).success);
}

try {
  await negatives();
  await failedSelection();
  await positive();
  console.log("RC2 isolated vocabularies, provider rejection, withdrawal and fresh actions passed");
} finally {
  Reflect.deleteProperty(globalThis, "paletteDispatch");
}
