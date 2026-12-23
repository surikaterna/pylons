import { deepStrictEqual, ok } from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileIdentity, metadata, pins, singleScript } from "./identity-build.js";
import { aliases, compileWebpack, graph } from "./inventory.js";

export const providerPins = {
  labelProvider: "80ecdc973b1db70d923fde376622a58237bfd5f9acb61b2fffb74747a63b1178",
  card: "7ad2ec53379db07addbd890ad93963b72a8b8a8dd78bef0b90f46a9e851ef7cd",
  search: pins.search,
} as const;

export const provider = { id: "labelProvider", scope: "default", key: "customer-label", version: "1.0.0", sha256: providerPins.labelProvider } as const;
const consumer = {
  scope: "default",
  requires: [
    { key: "react", requiredVersion: "19.2.8" },
    { key: "react/jsx-runtime", requiredVersion: "19.2.8" },
    { key: "customer-label", requiredVersion: "1.0.0" },
  ],
};
export const records = {
  pins: {
    labelProvider: { bytes: 450, sha256: providerPins.labelProvider },
    search: { bytes: 4606, sha256: providerPins.search },
    card: { bytes: 4768, sha256: providerPins.card },
  },
  consumers: { search: consumer, card: consumer },
};
export const approved = { ...records, provider };

async function library(output: string) {
  const { scope, provides } = metadata("card");
  deepStrictEqual(provides, [{ key: "customer-label", version: "1.0.0", eager: true }]);
  const [share] = provides;
  ok(share);
  const global = "labelProvider";
  const compilation = await compileWebpack({
    context: resolve("compiled/fixtures"),
    mode: "production",
    target: "web",
    entry: share.key,
    resolve: { alias: aliases },
    devtool: false,
    output: { path: output, filename: "entry.js", library: { type: "var", name: global }, chunkLoading: false, publicPath: "" },
  });
  const { chunk, asset, source } = singleScript(output, graph(compilation), global, providerPins.labelProvider);
  deepStrictEqual(chunk.modules, ["./label.js"]);
  ok(source.includes("{label:()=>") && source.includes("Customer: "));
  return { contributor: "card", global, scope, requires: [], provides, chunk, asset };
}

async function compile(suffix: string) {
  const provider = await library(resolve(`labelProvider${suffix}`));
  const card = await compileIdentity("card", resolve(`card${suffix}`), "consumer", providerPins.card);
  const search = await compileIdentity("search", resolve(`search${suffix}`), "identity", providerPins.search);
  deepStrictEqual([provider.scope, card.scope, search.scope], ["default", "default", "default"]);
  deepStrictEqual(card.provides, []);
  deepStrictEqual(search.provides, []);
  deepStrictEqual(card.requires, search.requires);
  const ui = { requiredVersion: "19.2.8", strictVersion: true, singleton: true, eager: true, fallback: false };
  deepStrictEqual(card.requires, [
    { key: "react", ...ui },
    { key: "react/jsx-runtime", ...ui },
    { key: "customer-label", ...ui, requiredVersion: "1.0.0", singleton: false },
  ]);
  return { provider, consumers: [card, search] };
}

export async function providerBuild() {
  const records = await compile("-provider");
  deepStrictEqual(await compile("-provider-repeat"), records);
  writeFileSync("provider.json", JSON.stringify(records));
  return records;
}

if (import.meta.main) console.log(JSON.stringify(await providerBuild()));
