import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ModuleFederationPlugin } from "@module-federation/enhanced/webpack";
import { inventory, type Producer } from "./inventory.js";

const enhanced: Producer = (options) => new ModuleFederationPlugin({ ...options, dts: false, manifest: false });

function checkConsumes(plugin: string, entry: string) {
  const blocks = Array.from(entry.matchAll(/fallback: ([^\n]+)\n[^}]+?shareKey: "([^"]+)"/g));
  const keys = plugin === "lookup" ? [] : ["customer-label", "react", "react/jsx-runtime"];
  deepStrictEqual(blocks.map((match) => match[2]).sort(), keys);
  for (const [block, fallback, key] of blocks) {
    const label = key === "customer-label";
    ok(block.includes(`requiredVersion: "${label ? "1.0.0" : "19.2.8"}"`));
    ok(block.includes(`singleton: ${!label},`) && block.includes("strictVersion: true,"));
    ok(block.includes('shareScope: ["default"]'));
    if (label && plugin === "card") ok(fallback?.includes("__webpack_require__.e(891)"));
    else ok(fallback?.includes(`throw new Error("Can not get '${key}'")`));
  }
}

function checkProviders(plugin: string, entry: string) {
  const mapping = entry
    .match(/federation\.initOptions\.shared = (.*?)__webpack_require__\.S =/s)?.[1]
    ?.replaceAll("/******/", "")
    .trim();
  if (plugin !== "card") return equal(mapping, "{}");
  ok(mapping);
  ok(mapping.startsWith('{\t"customer-label": [{\tversion: "1.0.0",'));
  ok(mapping.includes("get: () => (__webpack_require__.e(891)") && mapping.includes('scope: ["default"]'));
  deepStrictEqual(mapping.match(/"[^"]+": \[/g), ['"customer-label": [']);
  ok(mapping.includes('"requiredVersion":"1.0.0","strictVersion":true,"singleton":false'));
}

function checkLoader(path: string, card: boolean) {
  const entry = readFileSync(`${path}/entry.js`, "utf8");
  ok(entry.includes('__webpack_require__.p = ""'));
  ok(entry.includes("var url = __webpack_require__.p + __webpack_require__.u(chunkId)"));
  ok(entry.includes("__webpack_require__.l(url, loadingEnded") && entry.includes("script.src = url"));
  equal(entry.includes('register("customer-label", "1.0.0", () => (__webpack_require__.e(891)'), card);
  if (card) ok(readFileSync(`${path}/603.js`, "utf8").includes("__webpack_require__.e(/* import() */ 844)"));
  return entry;
}

for (const plugin of ["card", "search", "lookup"] as const) {
  const builtin = await inventory(plugin, true);
  const candidate = await inventory(plugin, true, enhanced);
  deepStrictEqual(
    candidate.map(({ file }) => file),
    builtin.map(({ file }) => file),
  );
  checkLoader(`${plugin}-explicit`, plugin === "card");
  const entry = checkLoader(`${plugin}-enhanced`, plugin === "card");
  checkProviders(plugin, entry);
  checkConsumes(plugin, entry);
  ok(entry.includes("_var_tmp_customer_author_") && entry.includes("importCallback"));
}
