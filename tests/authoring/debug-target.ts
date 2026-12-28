import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ArtifactBinding } from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";
import type { generate } from "../../packages/authoring/src/index.js";
import { approve, host, plan, ready } from "./runtime.js";

type Unit = ReturnType<typeof generate>["units"][number];
const compiler = "@pylons/authoring/compiler";

export async function capture(): Promise<ReturnType<typeof generate>> {
  const { generate }: typeof import("../../packages/authoring/src/index.js") = await import(compiler);
  return generate(resolve("author/plugin.ts"));
}

export function digest(unit: Unit) {
  return Bun.SHA256.hash(JSON.stringify(unit), "hex");
}

async function load(unit: Unit, binding: ArtifactBinding) {
  assert.equal(binding.artifactKey, unit.binding.artifactKey);
  assert.equal(binding.integrity.digest, digest(unit));
  const files = new Map(Object.entries(unit.sources).map(([name, text]) => [resolve("author", name), text]));
  const loaded: string[] = [];
  Bun.plugin({
    name: "captured-generation",
    setup(builder) {
      builder.onLoad({ filter: /\/author\/.*\.ts$/ }, ({ path }) => {
        const contents = files.get(path);
        assert(contents);
        loaded.push(path);
        return { loader: "ts", contents };
      });
    },
  });
  const entry = resolve("author", unit.entry);
  // Both disk reads would fail. Only the captured sources may execute at these URLs.
  writeFileSync(entry, 'throw Error("disk factory")');
  writeFileSync("author/shade.ts", 'throw Error("stale handler")');
  const module = await import(entry);
  assert.deepEqual(loaded, [entry, resolve("author/shade.ts")]);
  assert.deepEqual(Object.keys(module), ["factory"]);
  return module.factory;
}

async function run() {
  const generated = await capture();
  const [unit] = generated.units;
  assert(unit && unit.binding.artifactKey === "palette.dark");
  const pins = new Map(generated.units.map((item) => [item.binding.artifactKey, digest(item)]));
  assert.equal(digest(unit), process.argv[2]);
  const bindings = approve(generated, pins);
  const current = plan(generated, bindings, "debug");
  const loads: string[] = [];
  const cleanups: string[] = [];
  const runtime = host(
    () => current,
    loads,
    cleanups,
    (binding) => load(unit, binding),
  );
  const { capability } = unit.binding;
  const cancellation = fromAbortSignal(new AbortController().signal);
  try {
    assert((await runtime.apply(current)).success);
    assert((await runtime.demand(capability, cancellation)).success);
    const generation = ready(runtime, "dark");
    const invalid = await runtime.invoke(capability, { value: "7" }, { cancellation });
    assert.deepEqual(invalid, { success: false, error: { code: "invalid-input" } });
    assert.equal(Reflect.get(globalThis, "paletteDispatch"), undefined);
    console.log("ready");
    for await (const command of console) {
      assert.equal(command, "invoke");
      const result = await runtime.invoke(capability, { value: 7 }, { cancellation });
      assert.deepEqual(result, { success: true, data: { score: 14 } });
      assert.equal(ready(runtime, "dark"), generation);
      assert.equal(Reflect.get(globalThis, "paletteDispatch"), 1);
      assert((await runtime.shutdown()).success);
      assert.deepEqual(cleanups, [generation]);
      assert.deepEqual(loads, ["palette.dark"]);
      console.log(JSON.stringify(result));
      return;
    }
    assert.fail("no invocation");
  } finally {
    assert((await runtime.shutdown()).success);
  }
}

if (import.meta.main) await run();
