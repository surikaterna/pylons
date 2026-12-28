import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { InvocationContext, InvocationFailure, JsonValue, Result } from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";
import type { Runtime } from "@pylons/core";
import { strict } from "./artifacts.js";

type Call = (port: Pick<Runtime, "invoke">, context: InvocationContext, input: { value: number }) => Promise<Result<JsonValue, InvocationFailure>>;

const direct = `import type { Capability, InvocationContext, InvocationFailure, JsonValue, Result } from "@pylons/contracts";
interface Port {
  invoke(capability: Capability, input: JsonValue, context: InvocationContext): Promise<Result<JsonValue, InvocationFailure>>;
}
export async function call(port: Port, context: InvocationContext, input: { value: number }) {
  const response = await port.invoke({ capabilityId: "palette.dark", contractVersion: "1" }, input, context);
`;
const bare = `${direct}  return response;
}`;
const snapshot = `export { snapshotJson } from "@pylons/contracts";`;
const guarded = `import { snapshotJson } from "@pylons/contracts";
${direct}  if (!response.success) return response;
  try {
    const data = snapshotJson(response.data);
    if (typeof data === "object" && data !== null && Object.getPrototypeOf(data) === Object.prototype &&
        Object.keys(data).length === 1 && Object.hasOwn(data, "score") && "score" in data &&
        typeof data.score === "number" && Number.isFinite(data.score)) {
      return { success: true, data } as const;
    }
  } catch {
    // Reject non-JSON successes like the generated client.
  }
  return { success: false, error: { code: "provider-failed" } } as const;
}`;

async function bundle(name: string, source: string) {
  const file = resolve("calls", `${name}.ts`);
  writeFileSync(file, source);
  strict(file, [], "Bundler");
  const build = await Bun.build({ entrypoints: [file], format: "esm", target: "browser", minify: true, splitting: false, metafile: true });
  assert(build.success && build.metafile);
  const { inputs, outputs } = build.metafile;
  const paths = Object.keys(inputs).map((path) => resolve(path));
  assert(paths.includes(file));
  assert.equal(paths.includes(resolve("node_modules/@pylons/contracts/dist/index.js")), name !== "bare");
  for (const path of paths) {
    if (path !== file) assert(path.startsWith(`${resolve("node_modules/@pylons/contracts/dist")}/`) && path.endsWith(".js"), path);
  }
  const [meta] = Object.values(outputs);
  assert(meta && Object.keys(outputs).length === 1);
  assert.deepEqual(meta.imports, []);
  assert.deepEqual(meta.exports, [name === "snapshot" ? "snapshotJson" : "call"]);
  const [output] = build.outputs;
  assert(output && build.outputs.length === 1 && output.kind === "entry-point");
  const text = await output.text();
  assert.deepEqual(new Bun.Transpiler({ loader: "js" }).scanImports(text), []);
  assert.doesNotMatch(text, /paletteDispatch|paletteGate|palette\.zero|@pylons\/|typescript|node:|Bun\.|process\./);
  const raw = Buffer.from(text);
  const gzip = execFileSync("gzip", ["-n", "-9", "-c"], { input: raw });
  const br = execFileSync("brotli", ["-q", "11", "-c"], { input: raw });
  for (const [suffix, bytes] of Object.entries({ js: raw, gz: gzip, br })) writeFileSync(`calls/${name}.${suffix}`, bytes);
  return [raw.length, gzip.length, br.length] as const;
}

export async function compare(source: string, mode: string): Promise<Call> {
  mkdirSync("calls");
  for (const [name, text] of Object.entries({ bare, snapshot })) console.log(name, await bundle(name, text));
  const a = await bundle("guarded", guarded);
  const b = await bundle("client", source);
  console.log("raw/gzip/br guarded", a, "client", b, "delta", [b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  assert(mode === "guarded" || mode === "client");
  const { call }: { call: Call } = await import(resolve("calls", `${mode}.js`));
  assert.equal(typeof call, "function");
  // The generated provider normally rejects these before the caller can see them.
  const context = { cancellation: fromAbortSignal(new AbortController().signal) };
  const malformed: JsonValue[] = [{ score: "14" }, { score: 14, extra: true }, { score: NaN }, null];
  for (const data of malformed) {
    const result = await call({ invoke: async () => ({ success: true, data }) }, context, { value: 7 });
    assert.deepEqual(result, { success: false, error: { code: "provider-failed" } });
  }
  return call;
}
