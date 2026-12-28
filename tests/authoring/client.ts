import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fixture, strict } from "./artifacts.js";

const probe = `import type { InvocationContext, InvocationFailure, JsonValue, Result } from "@pylons/contracts";
import { call as dark } from "./dark/client.generated.ts";
import { call as zero } from "./zero/client.generated.ts";

type Port = Parameters<typeof dark>[0];
export async function types(port: Port, context: InvocationContext) {
  const input: Parameters<typeof dark>[2] = { value: 6 };
  input.value++;
  const result = await dark(port, context, input);
  if (result.success) {
    result.data.score satisfies number;
    // @ts-expect-error score is not a string or any
    result.data.score satisfies string;
    // @ts-expect-error snapshots freeze even fields declared mutable
    result.data.score++;
    // @ts-expect-error explicitly readonly fields stay readonly
    result.data.detail = { count: 0 };
    // @ts-expect-error nested snapshot fields are readonly too
    result.data.detail.count++;
  } else {
    result.error satisfies InvocationFailure;
  }
  zero(port, context) satisfies Promise<Result<number, InvocationFailure>>;
  // @ts-expect-error required request
  dark(port, context);
  // @ts-expect-error wrong field type
  dark(port, context, { value: "7" });
  // @ts-expect-error null is internal to zero's wire call
  zero(port, context, null);
}

export async function exercise() {
  const context = { cancellation: { cancelled: false, onCancel: () => ({ dispose() {} }) }, hostContext: {} };
  let calls = 0;
  let expected = "palette.dark";
  const payload = { score: 14, detail: { count: 7 } };
  let response: Result<JsonValue, InvocationFailure> = { success: true, data: payload };
  const port: Port = {
    async invoke(capability, input, request) {
      calls++;
      if (capability.capabilityId !== expected || capability.contractVersion !== "1") throw Error("wrong capability");
      if (request !== context) throw Error("lost invocation context");
      if (JSON.stringify(input) !== (expected === "palette.dark" ? '{"value":7}' : 'null')) throw Error("wrong input");
      return response;
    }
  };
  async function once() {
    const before = calls;
    const result = await dark(port, context, { value: 7 });
    if (calls !== before + 1) throw Error("expected one invocation");
    return result;
  }
  const result = await once();
  if (!result.success || result.data.score !== 14 || result.data === payload) throw Error("bad snapshot");
  if (result.data.detail.count !== 7 || result.data.detail === payload.detail) throw Error("bad nested snapshot");
  if (!Object.isFrozen(result.data) || !Object.isFrozen(result.data.detail)) throw Error("mutable snapshot");
  for (const data of [{ ...payload, score: "bad" }, { ...payload, extra: true }, { ...payload, score: NaN }]) {
    response = { success: true, data };
    const bad = await once();
    if (bad.success || bad.error.code !== "provider-failed") throw Error("accepted malformed success");
  }
  for (const code of ["unavailable", "denied", "invalid-input", "provider-failed", "cancelled"] as const) {
    context.cancellation.cancelled = code === "cancelled";
    response = { success: false, error: { code } };
    if (await once() !== response) throw Error("lost failure");
  }
  context.cancellation.cancelled = false;
  expected = "palette.zero";
  response = { success: true, data: 0 };
  const before = calls;
  const empty = await zero(port, context);
  if (calls !== before + 1 || !empty.success || empty.data !== 0) throw Error("zero dispatch");
}`;

assert.match(process.cwd(), /^\/var\/tmp\/pylons-authoring\.\w+\/consumer$/);
const compiler = "@pylons/authoring/compiler";
const packed: typeof import("../../packages/authoring/src/index.js") = await import(compiler);
mkdirSync("author");
const shade = `export async function shade({ value }: { value: number }): Promise<{ score: number; readonly detail: { count: number } }> {
  return { score: value * 2, detail: { count: value } };
}`;
for (const [name, text] of Object.entries({ ...fixture, shade })) writeFileSync(`author/${name}.ts`, text);
const entry = resolve("author/entry.ts");
const { clients, ...providers } = packed.generateWithClients(entry);
assert.deepEqual(providers, packed.generate(entry));
rmSync("author", { recursive: true });
assert.deepEqual(
  clients.map(({ binding }) => binding),
  providers.bindings,
);
const files = clients.map(({ binding, entry, source }) => {
  assert.equal(entry, "./client.generated.ts");
  const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(source);
  assert.deepEqual(
    imports.map(({ path }) => path),
    ["@pylons/contracts"],
  );
  const directory = resolve("clients", binding.extensionId);
  mkdirSync(directory, { recursive: true });
  const file = resolve(directory, entry);
  writeFileSync(file, source);
  return file;
});
const consumer = resolve("clients/consumer.ts");
writeFileSync(consumer, probe);
strict(consumer, files, "NodeNext");
strict(consumer, files, "Bundler");
await (await import(consumer)).exercise();
console.log("Packed typed clients: strict isolated calls, context, failures, result guards and zero-argument dispatch passed");
