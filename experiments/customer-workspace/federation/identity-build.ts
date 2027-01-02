import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build, checkSharing, files, graph, identityShares } from "./inventory.js";

export const pins = {
  card: "0b7e08ca4447c5c79fe7e05c2056d7d8988c2cb2dc22e2769cd67e1f8b9e44b8",
  search: "8b8a0051105d4b7a4a0fa725b384fc8d647546415cb94e7cf4438864c5800db2",
} as const;

export function metadata(plugin: "card" | "search", consumerOnly = false) {
  const shares = Object.entries(identityShares(plugin, consumerOnly));
  const requires = shares.map(([key, config]) => ({
    key,
    requiredVersion: config.requiredVersion,
    strictVersion: config.strictVersion,
    singleton: "singleton" in config && config.singleton,
    eager: config.eager,
    fallback: !("import" in config && config.import === false),
  }));
  const provides = shares.flatMap(([key, config]) => ("version" in config ? [{ key, version: config.version, eager: config.eager }] : []));
  return { scope: "default", requires, provides };
}

export function singleScript(output: string, chunks: ReturnType<typeof graph>, global: string, pin: string) {
  const assets = files(output);
  const [chunk] = chunks;
  const [asset] = assets;
  ok(chunk && asset);
  equal(chunks.length, 1);
  equal(assets.length, 1);
  equal(asset.file, "entry.js");
  deepStrictEqual(chunk.files, [asset.file]);
  deepStrictEqual(chunk.children, []);
  ok(asset.bytes <= 16384);
  const source = readFileSync(resolve(output, asset.file), "utf8");
  equal(Buffer.byteLength(source), asset.bytes);
  equal(asset.sha256, pin, `${global}: unreviewed script`);
  ok(source.startsWith(`var ${global};`));
  ok(!/createElement|import\s*\(|importScripts|\.src\s*=/.test(source));
  return { source, chunk, asset };
}

export async function compileIdentity(plugin: "card" | "search", output: string, profile: "identity" | "consumer", pin: string) {
  const chunks = graph(await build(plugin, true, output, profile));
  const { source, chunk, asset } = singleScript(output, chunks, plugin, pin);
  ok(source.includes('"./identity"') && source.includes('"./customer"'));
  checkSharing(plugin, chunk.modules, profile);
  return { plugin, ...metadata(plugin, profile === "consumer"), chunk, asset };
}

export async function identityBuild() {
  const records = [];
  for (const plugin of ["card", "search"] as const) {
    const record = await compileIdentity(plugin, resolve(`${plugin}-identity`), "identity", pins[plugin]);
    deepStrictEqual(await compileIdentity(plugin, resolve(`${plugin}-repeat`), "identity", pins[plugin]), record);
    records.push(record);
  }
  writeFileSync("identity.json", JSON.stringify(records));
  return records;
}

export async function approvals() {
  const records = await identityBuild();
  return Promise.all(
    records.map(async ({ plugin, requires, provides, asset }) => {
      const file = Bun.file(`${plugin}-identity/entry.js`);
      const data = await file.slice(0, 16385).arrayBuffer();
      equal(data.byteLength, asset.bytes);
      const digest = Buffer.from(pins[plugin], "hex").toString("base64");
      return { plugin, requires, provides, bytes: asset.bytes, digest, body: Buffer.from(data).toString("base64") };
    }),
  );
}

if (import.meta.main) console.log(JSON.stringify(await identityBuild()));
