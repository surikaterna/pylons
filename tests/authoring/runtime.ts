import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type ArtifactBinding,
  type Capability,
  type LoadRequest,
  type ParsedResolvedPlan,
  type PluginFactory,
  parseResolvedPlan,
  type ResolvedPlan,
} from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";
import { createRuntime, createVersionOwnership, type Runtime } from "@pylons/core";
import type { generate } from "../../packages/authoring/src/index.js";

type Generated = ReturnType<typeof generate>;
const authorizationId = "local-operator";
const cancellation = fromAbortSignal(new AbortController().signal);
const unavailable = { success: false, error: { code: "unavailable" } };
const input = { value: 7 };
const expected = { success: true, data: { score: 14 } };

export function approve({ definition, bindings }: Generated, digests: ReadonlyMap<string, string>) {
  const { pluginId, definitionVersion } = definition.identity;
  assert.deepEqual([pluginId, definitionVersion], ["palette", "1.2.3"]);
  const allowed = new Map([
    ["dark", "palette.dark"],
    ["zero", "palette.zero"],
  ]);
  assert.equal(bindings.length, allowed.size);
  return bindings.map(({ extensionId, artifactKey, capability }): ArtifactBinding => {
    assert.equal(allowed.get(extensionId), artifactKey);
    allowed.delete(extensionId);
    const extension = definition.extensions.find(({ id }) => id === extensionId);
    assert.equal(extension?.artifactKey, artifactKey);
    assert.deepEqual(extension?.provides, [capability]);
    const digest = digests.get(artifactKey);
    assert(digest);
    return {
      extensionId,
      artifactKey,
      artifactVersion: definitionVersion,
      locator: `https://fixture.invalid/${artifactKey}.min.js`,
      loaderId: "local",
      integrity: { algorithm: "sha256", digest },
    };
  });
}

export function plan({ definition }: Generated, operatorBindings: ArtifactBinding[], revision: string) {
  const { pluginId, definitionVersion } = definition.identity;
  const ref = { pluginId, definitionVersion };
  const selectedExtensions = operatorBindings.map(({ extensionId }) => extensionId);
  const parsed = parseResolvedPlan({
    schemaVersion: 3,
    provenance: { sourceId: "local", revision, authorizationId },
    inventory: {
      schemaVersion: 3,
      revision,
      installations: [{ definition: ref, enabled: true, selectedExtensions, operatorBindings }],
    },
    definitions: [definition],
    configs: [{ schemaVersion: 2, revision, definition: ref, values: {} }],
  } satisfies ResolvedPlan);
  assert(parsed.success);
  return parsed.data;
}

function approved(plan: ParsedResolvedPlan, request: Pick<LoadRequest, "definition" | "host"> & Partial<Pick<LoadRequest, "extension" | "binding">>) {
  const { extension, binding, definition } = request;
  const installation = plan.inventory.installations.find(
    ({ definition: ref }) => ref.pluginId === definition.identity.pluginId && ref.definitionVersion === definition.identity.definitionVersion,
  );
  return (
    request.host === "browser" &&
    plan.definitions.includes(definition) &&
    extension &&
    request.definition.extensions.includes(extension) &&
    binding &&
    installation?.operatorBindings.includes(binding) &&
    binding.extensionId === extension.id &&
    binding.artifactKey === extension.artifactKey
  );
}

function checkedBytes(binding: ArtifactBinding, bytes: Buffer) {
  assert.equal(Bun.SHA256.hash(bytes, "hex"), binding.integrity.digest);
  return bytes;
}

function checkBoundary(plan: ParsedResolvedPlan) {
  const contracts = Bun.resolveSync("@pylons/contracts", import.meta.dir);
  for (const name of ["@pylons/core", "@pylons/authoring/compiler"]) {
    const entry = Bun.resolveSync(name, import.meta.dir);
    assert(entry.startsWith(`${resolve("node_modules", name)}/`));
    assert.equal(Bun.resolveSync("@pylons/contracts", resolve(entry, "..")), contracts);
  }
  const definition = plan.definitions[0];
  const extension = definition?.extensions[0];
  const [binding, other] = plan.inventory.installations[0]?.operatorBindings ?? [];
  assert(definition && extension && binding && other);
  assert(!approved(plan, { definition, extension, binding: other, host: "browser" }));
  assert.throws(() => checkedBytes(binding, readFileSync(resolve("out", `${other.artifactKey}.min.js`))));
}

async function loadFactory(binding: ArtifactBinding): Promise<PluginFactory> {
  return importFactory(binding, readFileSync(resolve("out", `${binding.artifactKey}.min.js`)));
}

export async function importFactory(binding: ArtifactBinding, artifact: Buffer): Promise<PluginFactory> {
  const bytes = checkedBytes(binding, artifact);
  // Import the checked buffer, not a second file read or the fake-port module cache.
  const module = await import(`data:text/javascript;base64,${bytes.toString("base64")}`);
  assert.deepEqual(Object.keys(module), ["factory"]);
  assert.equal(typeof module.factory.activate, "function");
  return module.factory;
}

export function host(
  current: () => ParsedResolvedPlan,
  loads: string[],
  cleanups: string[],
  load = loadFactory,
  supportedContributionKinds: readonly string[] = [],
  versionOwnership = createVersionOwnership(),
) {
  return createRuntime({
    context: { authorizationId },
    host: "browser",
    hostContractVersion: "1",
    policy: {
      async evaluate(request) {
        const allowed =
          request.context.authorizationId === authorizationId &&
          current().inventory.installations.includes(request.selection) &&
          request.selection.definition.pluginId === request.definition.identity.pluginId;
        return allowed && approved(current(), request) ? { kind: "allow" } : { kind: "deny", code: "unauthorized" };
      },
    },
    loader: {
      async load(request) {
        if (!approved(current(), request) || request.cancellation.cancelled) return { success: false, error: { code: "denied" } };
        const factory = await load(request.binding);
        loads.push(request.binding.artifactKey);
        return { success: true, data: observeCleanup(factory, cleanups) };
      },
    },
    clock: {
      now: Date.now,
      schedule(delay, callback) {
        const timer = setTimeout(callback, delay);
        return { dispose: () => clearTimeout(timer) };
      },
    },
    bounds: { policy: 5000, load: 5000, activation: 5000, invocation: 5000, replacement: 5000, cleanup: 5000 },
    observer: { observe() {} },
    diagnostics: { write() {} },
    supportedContributionKinds,
    securityStartupCapabilities: [],
    hostCapabilities: [],
    versionOwnership,
  });
}

function observeCleanup(factory: PluginFactory, cleanups: string[]): PluginFactory {
  return {
    async activate(context) {
      const active = await factory.activate(context);
      if (!active.success) return active;
      return {
        success: true,
        data: {
          async cleanup() {
            const result = await active.data.cleanup();
            if (result.success) cleanups.push(context.generation.generationId);
            return result;
          },
        },
      };
    },
  };
}

export function ready(runtime: Runtime, id: string) {
  const snapshot = runtime.snapshots().find((item) => item.extensionId === id);
  assert(snapshot?.state === "ready");
  return snapshot.generation.generationId;
}

async function revokePending(runtime: Runtime, capability: Capability) {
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
    const pending = runtime.invoke(capability, { value: -4 }, { cancellation });
    await Promise.race([entered.promise, pending.then(() => assert.fail("handler did not enter"))]);
    const revoked = runtime.revoke();
    gate.resolve();
    const result = await pending;
    assert(!result.success && (result.error.code === "cancelled" || result.error.code === "unavailable"));
    assert((await revoked).success);
  } finally {
    gate.resolve();
    Reflect.deleteProperty(globalThis, "paletteGate");
  }
}

export async function exerciseRuntime(generated: Generated, digests: ReadonlyMap<string, string>) {
  const bindings = approve(generated, digests);
  let current = plan(generated, bindings, "1");
  checkBoundary(current);
  const [lazy, startup] = generated.bindings;
  assert(lazy && startup);
  const loads: string[] = [];
  const cleanups: string[] = [];
  const runtime = host(() => current, loads, cleanups);
  const invoke = () => runtime.invoke(lazy.capability, input, { cancellation });
  try {
    assert((await runtime.apply(current)).success);
    assert.deepEqual(loads, []);
    assert((await runtime.startup()).success);
    const first = ready(runtime, startup.extensionId);
    assert.deepEqual(await runtime.invoke(startup.capability, null, { cancellation }), { success: true, data: 0 });
    assert.deepEqual(await invoke(), unavailable);
    assert.deepEqual(loads, [startup.artifactKey]);
    assert((await runtime.demand(lazy.capability, cancellation)).success);
    const old = ready(runtime, lazy.extensionId);
    assert.deepEqual(loads, [startup.artifactKey, lazy.artifactKey]);
    const invalid = await runtime.invoke(lazy.capability, { value: "7" }, { cancellation });
    assert.deepEqual(invalid, { success: false, error: { code: "invalid-input" } });
    assert.equal(Reflect.get(globalThis, "paletteDispatch"), 0);
    assert.deepEqual(await invoke(), expected);
    await revokePending(runtime, lazy.capability);
    assert.deepEqual([...cleanups].sort(), [first, old].sort());
    Reflect.deleteProperty(globalThis, "paletteDispatch");
    assert.deepEqual(await invoke(), unavailable);
    current = plan(generated, bindings, "2");
    assert((await runtime.apply(current)).success);
    assert.deepEqual(await invoke(), unavailable);
    assert.equal(Reflect.get(globalThis, "paletteDispatch"), undefined);
    assert((await runtime.demand(lazy.capability, cancellation)).success);
    const fresh = ready(runtime, lazy.extensionId);
    assert.notEqual(fresh, old);
    assert.deepEqual(await invoke(), expected);
    assert.deepEqual(loads, [startup.artifactKey, lazy.artifactKey, lazy.artifactKey]);
    assert((await runtime.shutdown()).success);
    assert.deepEqual([...cleanups].sort(), [first, old, fresh].sort());
    assert.deepEqual(await invoke(), { success: false, error: { code: "cancelled" } });
  } finally {
    Reflect.deleteProperty(globalThis, "paletteDispatch");
    assert((await runtime.shutdown()).success);
  }
}
