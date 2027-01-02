import assert from "node:assert/strict";
import type { Capability, JsonValue, PluginFactory, Provider } from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";

type Scenario = "normal" | "early" | "late" | "reject" | "throw" | "broken";
const definition = { pluginId: "palette", definitionVersion: "1.2.3" };
const failure = (code: string) => ({ success: false, error: { code } });

async function activate(factory: PluginFactory, key: string, scenario: Scenario) {
  const controller = new AbortController();
  const registered: Capability[] = [];
  let provider: Provider | undefined;
  let disposals = 0;
  if (scenario === "early") controller.abort();
  const result = await factory.activate({
    generation: { definition, generationId: "g1", desiredRevision: "1" },
    host: "browser",
    configuration: { schemaVersion: 2, revision: "1", definition, values: {} },
    cancellation: fromAbortSignal(controller.signal),
    resources: { own: () => assert.fail("unexpected resource") },
    providers: {
      register(capability, candidate) {
        registered.push(capability);
        if (scenario === "reject") return failureRegistration();
        if (scenario === "throw") throw Error("private registration");
        provider = candidate;
        if (scenario === "late") controller.abort();
        return { success: true, data: { dispose } };
      },
    },
  });
  function dispose() {
    disposals++;
    if (scenario === "broken") throw Error("private disposal");
    provider = undefined;
  }
  assert.deepEqual(registered, scenario === "early" ? [] : [{ capabilityId: key, contractVersion: "1" }]);
  assert.equal(disposals, scenario === "late" ? 1 : 0);
  return { result, provider, disposals: () => disposals };
}

function failureRegistration() {
  return { success: false, error: { code: "duplicate-provider" } } as const;
}

async function calls(provider: Provider, zero: boolean) {
  const controller = new AbortController();
  const cancellation = fromAbortSignal(controller.signal);
  const invoke = (input: JsonValue) => provider.invoke(input, { cancellation });
  const valid = zero ? null : { value: 7 };
  const reset = () => Reflect.deleteProperty(globalThis, "paletteDispatch");
  const dispatched = () => Reflect.get(globalThis, "paletteDispatch");
  reset();
  try {
    const invalid = zero ? [{}, false, 1, []] : [null, {}, [], { value: "7" }, { value: 1, extra: true }, { value: Infinity }];
    for (const input of invalid) {
      assert.deepEqual(await invoke(input), failure("invalid-input"));
      assert.equal(dispatched(), undefined);
    }
    let reads = 0;
    const accessor = {
      get value() {
        reads++;
        return 7;
      },
    };
    assert.deepEqual(await invoke(accessor), failure("invalid-input"));
    assert.equal(reads, 0);
    assert.equal(dispatched(), undefined);
    const result = await invoke(valid);
    assert.deepEqual(result, { success: true, data: zero ? 0 : { score: 14 } });
    assert(result.success && Object.isFrozen(result.data));
    assert.equal(dispatched(), zero ? 0 : 1);
    if (!zero) {
      for (const value of [-1, -2, -3]) assert.deepEqual(await invoke({ value }), failure("provider-failed"));
    }
    reset();
    const pending = invoke(valid);
    assert.equal(dispatched(), zero ? 0 : 1);
    controller.abort();
    assert.deepEqual(await pending, failure("cancelled"));
    reset();
    assert.deepEqual(await invoke(valid), failure("cancelled"));
    assert.equal(dispatched(), undefined);
  } finally {
    reset();
  }
}

export async function exerciseFactory(factory: PluginFactory, key: string) {
  for (const scenario of ["early", "late", "reject", "throw"] as const) {
    const { result, provider } = await activate(factory, key, scenario);
    assert.deepEqual(result, failure(scenario === "early" || scenario === "late" ? "cancelled" : "initialization-failed"));
    assert.equal(provider, undefined);
  }
  for (const scenario of ["normal", "broken"] as const) {
    const { result, provider, disposals } = await activate(factory, key, scenario);
    assert(result.success && provider);
    if (scenario === "normal") await calls(provider, key === "palette.zero");
    const expected = scenario === "broken" ? failure("cleanup-failed") : { success: true, data: undefined };
    const { data } = result;
    assert.deepEqual(await Promise.all([data.cleanup(), data.cleanup()]), [expected, expected]);
    assert.deepEqual(await data.cleanup(), expected);
    assert.equal(disposals(), 1);
  }
}
