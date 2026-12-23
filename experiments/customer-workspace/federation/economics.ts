import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chunksBuild } from "./chunks-build.js";
import { identityBuild } from "./identity-build.js";
import { build, type Control, files, graph } from "./inventory.js";
import { providerBuild } from "./provider-build.js";

type Asset = ReturnType<typeof files>[number];

const controlPins = {
  privateLabel: {
    card: "148b4dc7844c7cc0c01c524185f395a1dac9dbc533ad9db0a2502197cc480aa5",
    search: "56ab9fd633e594aab464913c5e4685ff8c09cc2a91e3cf9bc55cf602f2e9c762",
  },
  privateReact: {
    card: "5cb77e0004ad9120adbc9d29678509b022867e51a5854f90c41c304c3532c407",
    search: "bea47b5985adc9b7f2bd2b0a3b93cb89372e62b34e91ddf726933d4e242556e8",
  },
};

function measure(directory: string, asset: Asset) {
  const input = readFileSync(resolve(directory, asset.file));
  equal(input.length, asset.bytes);
  const gzip = execFileSync("/usr/bin/gzip", ["-n", "-9", "-c"], { input }).length;
  const br = execFileSync("/usr/bin/brotli", ["-q", "11", "-c"], { input }).length;
  return { ...asset, gzip, br };
}

async function control(plugin: "card" | "search", profile: Control) {
  const directory = `${plugin}-${profile}`;
  const compile = async (path: string) => {
    const chunks = graph(await build(plugin, true, resolve(path), profile));
    return { chunks, assets: files(path) };
  };
  const result = await compile(directory);
  deepStrictEqual(await compile(`${directory}-repeat`), result);
  const { chunks, assets } = result;
  const [chunk] = chunks;
  const [asset] = assets;
  ok(chunk && asset);
  equal(asset.sha256, controlPins[profile][plugin]);
  equal(chunks.length, 1);
  deepStrictEqual(chunk.files, ["entry.js"]);
  deepStrictEqual(chunk.children, []);
  const duplicate = profile === "privateReact";
  const names = duplicate ? ["entry.js", "entry.js.LICENSE.txt"] : ["entry.js"];
  deepStrictEqual(
    assets.map(({ file }) => file),
    names,
  );
  const expected = ["container entry", `./${plugin}.js`, "./label.js"];
  if (plugin === "card") expected.push("./detail.js");
  expected.push("./identity.js");
  if (duplicate) {
    const react = "../../../../../node_modules/react/";
    expected.push(...["index.js", "jsx-runtime.js", "cjs/react.production.js", "cjs/react-jsx-runtime.production.js"].map((file) => react + file));
  } else {
    for (const key of ["react", "react/jsx-runtime"]) expected.push(`consume shared module (default) ${key}@=19.2.8 (strict) (singleton) (eager)`);
  }
  deepStrictEqual(chunk.modules, expected.sort());
  return { plugin, chunk, script: measure(directory, asset), notices: assets.slice(1) };
}

type Script = ReturnType<typeof measure>;

function totals(...scripts: Script[]) {
  const sum = (key: "bytes" | "gzip" | "br") => scripts.reduce((total, script) => total + script[key], 0);
  return { requests: scripts.length, bytes: sum("bytes"), gzip: sum("gzip"), br: sum("br") };
}

function pair(card: Script, search: Script, ...provider: Script[]) {
  return { first: totals(...provider, card), incremental: totals(search), both: totals(...provider, card, search) };
}

function consumers(records: Awaited<ReturnType<typeof identityBuild>>, suffix: string, ...provider: Script[]) {
  const [card, search] = records;
  ok(card && search);
  deepStrictEqual(
    records.map(({ plugin }) => plugin),
    ["card", "search"],
  );
  const first = measure(`card-${suffix}`, card.asset);
  const second = measure(`search-${suffix}`, search.asset);
  return { records, scripts: [...provider, first, second], costs: pair(first, second, ...provider) };
}

async function controls(profile: Control) {
  const card = await control("card", profile);
  const search = await control("search", profile);
  return { card, search, costs: pair(card.script, search.script) };
}

async function economics() {
  // Metadata-only discovery precedes activation, so the model selects no producer scripts.
  const discovery = totals();
  const b1 = consumers(await identityBuild(), "identity");
  const { provider, consumers: detached } = await providerBuild();
  const d1 = consumers(detached, "provider", measure("labelProvider-provider", provider.asset));
  const privateLabel = await controls("privateLabel");
  const privateReact = await controls("privateReact");
  const { scripts, chunks } = await chunksBuild();
  const measured = scripts.map((asset) => ({ ...measure("chunks", asset), phase: asset.phase }));
  const startup = totals(...measured.filter(({ phase }) => phase !== "deferred"));
  const deferred = totals(...measured.filter(({ phase }) => phase === "deferred"));
  const c1 = { chunks, measured, startup, deferred, complete: totals(...measured) };
  return { discovery, b1, d1: { provider, ...d1 }, privateLabel, privateReact, c1 };
}

function checkReceipt({ discovery, b1, d1, privateLabel, privateReact, c1 }: Awaited<ReturnType<typeof economics>>) {
  const row = ({ requests, bytes, gzip, br }: ReturnType<typeof totals>) => [requests, bytes, gzip, br];
  deepStrictEqual(row(discovery), [0, 0, 0, 0]);
  const costs = [b1, d1, privateLabel, privateReact].flatMap(({ costs }) => [costs.first, costs.incremental, costs.both]);
  deepStrictEqual([...costs, c1.startup, c1.deferred, c1.complete].map(row), [
    [1, 5035, 2408, 2194],
    [1, 4606, 2221, 2016],
    [2, 9641, 4629, 4210],
    [2, 5218, 2593, 2322],
    [1, 4606, 2221, 2016],
    [3, 9824, 4814, 4338],
    [1, 4313, 2131, 1932],
    [1, 4151, 2062, 1870],
    [2, 8464, 4193, 3802],
    [1, 3590, 1566, 1357],
    [1, 3416, 1491, 1302],
    [2, 7006, 3057, 2659],
    [3, 6302, 3205, 2927],
    [1, 163, 149, 119],
    [4, 6465, 3354, 3046],
  ]);
}

if (import.meta.main) {
  equal(execFileSync("/usr/bin/gzip", ["--version"]).toString().split("\n")[0], "gzip 1.15");
  equal(execFileSync("/usr/bin/brotli", ["--version"]).toString().trim(), "brotli 1.2.0");
  const receipt = await economics();
  checkReceipt(receipt);
  console.log(JSON.stringify(receipt));
}
