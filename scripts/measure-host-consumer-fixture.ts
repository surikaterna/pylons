import assert from "node:assert/strict";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { stagePackedTarball, verifyInstalledTarball } from "../tests/quickstart/packed-members.js";
import { contractsManifest, coreManifest } from "./package-policy.js";

// Run via PYLONS_MEASURE_HOST=1 bun scripts/verify-core-package.ts after build.
const abortImport = 'import {fromAbortSignal} from "@pylons/contracts/abort";';
const hostImport = 'import {createClock,invokeHostMethod} from "@pylons/core/host";';
const call = `return invokeHostMethod({
  host:"browser", authorizationId:"editor", capability:{capabilityId:"validation",contractVersion:"opaque"},
  clock:createClock(globalThis), lifetime, invocationMs:1000, cleanupMs:1000, authorized, isReady, method
});`;
const probes = {
  abort: `${abortImport}
    export function subscribe(signal, stop){return fromAbortSignal(signal).onCancel(stop);}`,
  host: `${hostImport}
    export function run(lifetime, authorized, isReady, method){${call}}`,
  combined: `${abortImport}\n${hostImport}
    export function run(signal, authorized, isReady, method){const lifetime=fromAbortSignal(signal);${call}}`,
};

function digest(bytes: Uint8Array) {
  assert(bytes.byteLength);
  return { bytes: bytes.byteLength, sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") };
}

function compress(cmd: string[], stdin: Uint8Array) {
  const result = Bun.spawnSync(cmd, { stdin, timeout: 60_000 });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  return digest(result.stdout);
}

async function measure(name: string, source: string) {
  const entry = `probe-${name}.js`;
  await Bun.write(entry, source);
  const build = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm", minify: true, metafile: true });
  const [file] = build.outputs;
  assert(build.success && file?.kind === "entry-point" && build.outputs.length === 1 && build.metafile);
  const [output] = Object.values(build.metafile.outputs);
  assert(output && !output.imports.length);
  assert.deepEqual(output.exports, [name === "abort" ? "subscribe" : "run"]);
  const inputs = Object.keys(build.metafile.inputs).sort();
  for (const input of inputs) {
    assert(input === entry || /^node_modules\/@pylons\/(?:contracts|core)\/dist\/[\w-]+\.js$/.test(input), input);
    const path = join(process.cwd(), input);
    assert.equal(await realpath(path), path);
  }
  assert.equal(inputs.includes("node_modules/@pylons/core/dist/host.js"), name !== "abort");
  assert.equal(inputs.includes("node_modules/@pylons/contracts/dist/abort.js"), name !== "host");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const gzip = compress(["gzip", "-n", "-9", "-c"], bytes);
  const brotli = compress(["brotli", "-q", "11", "-c"], bytes);
  console.log(JSON.stringify({ name, raw: digest(bytes), gzip, brotli, inputs }));
}

const [contracts, core] = process.argv.slice(2);
assert(contracts && core);
const cwd = process.cwd();
const manifest: unknown = await Bun.file("package.json").json();
assert(manifest && typeof manifest === "object" && "name" in manifest && manifest.name === "pylons-core-clean-consumer");
await mkdir(join(cwd, "tarballs"));
await verifyInstalledTarball(cwd, contractsManifest.name, await stagePackedTarball(cwd, contracts, contractsManifest));
await verifyInstalledTarball(cwd, coreManifest.name, await stagePackedTarball(cwd, core, coreManifest));
for (const [name, source] of Object.entries(probes)) await measure(name, source);
