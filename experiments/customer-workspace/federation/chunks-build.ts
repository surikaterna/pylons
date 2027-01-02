import { deepStrictEqual, equal, ok, throws } from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import webpack from "webpack";
import { checkSharing, files, graph, identityShares } from "./inventory.js";

export const cardPins = [
  { phase: "entry", id: 509, file: "entry.js", bytes: 5749, sha256: "f1f9ec56306bc8ec19621411845c1d70d127416dce0f0d37c4f1e430cbf82d0c" },
  { phase: "startup", id: 603, file: "603.js", bytes: 359, sha256: "334e6e9e6d1ebcdd7846aac7bd7e0355fc921d8caf1eb3ab85a94647b143ce19" },
  { phase: "startup", id: 659, file: "659.js", bytes: 194, sha256: "550c84396f72ee088e2550edc00945ceea6b2bdaa34aadd63b539f3f646daed3" },
  { phase: "deferred", id: 844, file: "844.js", bytes: 163, sha256: "664fee2420ea80e80dc0f6184f971c51898193e803c3c1aeef2edda27105b2aa" },
] as const;

const children = cardPins.filter(({ phase }) => phase !== "entry").map(({ id }) => id);

class CardLoader extends webpack.RuntimeModule {
  constructor() {
    super("approved card chunks");
  }

  override generate() {
    return `${webpack.RuntimeGlobals.loadScript} = (url, done, key, id) => {
  Promise.resolve().then(() => {
    if (!${JSON.stringify(children)}.includes(id)) throw Error("Unknown Card chunk");
    return self.loadApprovedCardChunk(id);
  }).then(() => done({type:"load"}), () => done({type:"error"}));
};`;
  }
}

function bridge(compiler: webpack.Compiler) {
  compiler.hooks.thisCompilation.tap("CardBridge", (compilation) => {
    // Bail before RuntimePlugin can install webpack's DOM script loader.
    compilation.hooks.runtimeRequirementInTree.for(webpack.RuntimeGlobals.loadScript).tap({ name: "CardBridge", stage: -1 }, (chunk) => {
      compilation.addRuntimeModule(chunk, new CardLoader());
      return true;
    });
  });
}

function compile(output: string) {
  const container = new webpack.container.ModuleFederationPlugin({
    name: "card",
    filename: "entry.js",
    exposes: { "./customer": "./card.js", "./identity": "./identity.js" },
    shared: identityShares("card"),
  });
  const compiler = webpack({
    context: resolve("compiled/fixtures"),
    mode: "production",
    target: "web",
    entry: {},
    devtool: false,
    optimization: { minimize: true, concatenateModules: false },
    resolve: { alias: { "customer-label$": resolve("compiled/fixtures/label.js") } },
    output: { path: output, uniqueName: "card", publicPath: "" },
    plugins: [container, bridge],
  });
  return new Promise<webpack.Compilation>((accept, reject) => {
    compiler.run((error, stats) =>
      compiler.close((closed) => {
        if (error || closed || !stats || stats.hasErrors() || stats.hasWarnings()) {
          reject(error ?? closed ?? Error(stats?.toString("errors-warnings") ?? "Missing webpack stats"));
        } else accept(stats.compilation);
      }),
    );
  });
}

function checkGraph(chunks: ReturnType<typeof graph>) {
  checkSharing(
    "card",
    chunks.flatMap((chunk) => chunk.modules),
    "identity",
  );
  deepStrictEqual(
    chunks.map(({ id, files, children }) => [id, files, children]),
    [
      [509, ["entry.js"], [603, 659, 980]],
      [603, ["603.js"], [844]],
      [659, ["659.js"], []],
      [844, ["844.js"], []],
      [980, [], [844]],
    ],
  );
  for (const [id, name] of [
    [603, "card"],
    [659, "identity"],
    [844, "detail"],
  ] as const) {
    deepStrictEqual(chunks.find((chunk) => chunk.id === id)?.modules, [`./${name}.js`]);
  }
}

function checkSource(source: string, id: number) {
  const alternate = /\b(?:document|createElement|importScripts|fetch|XMLHttpRequest|Worker|WebSocket|eval|Function)\b|\.src\s*=|\bimport\s*\(/;
  ok(!alternate.test(source), "alternate loader");
  const requests = source.match(/\.e\([^)]*\)/g) ?? [];
  if (id === 509) {
    deepStrictEqual(requests, [".e(980)", ".e(603)", ".e(980)", ".e(659)"]);
    equal(source.match(/\.l=/g)?.length, 1);
    equal(source.match(/\.l\(/g)?.length, 1);
    equal(source.match(/loadApprovedCardChunk/g)?.length, 1);
    ok(source.includes(`!${JSON.stringify(children)}.includes(`) && /self\.loadApprovedCardChunk\(\w+\)/.test(source));
    return;
  }
  ok(source.includes(`webpackChunkcard||[]).push([[${id}],`));
  ok(!/loadApprovedCardChunk|\.l[=(]/.test(source));
  deepStrictEqual(requests, id === 603 ? [".e(844)"] : [], "unexpected child request");
}

function inventory(assets: ReturnType<typeof files>) {
  deepStrictEqual(
    assets.map(({ file }) => file),
    cardPins.map(({ file }) => file).sort(),
    "unlisted or missing asset",
  );
  return cardPins.map(({ phase, id, file, bytes, sha256 }) => {
    const asset = assets.find((item) => item.file === file);
    ok(asset);
    deepStrictEqual(asset, { file, bytes, sha256 }, `unreviewed ${file}`);
    return { phase, id, ...asset };
  });
}

async function build(output: string) {
  const chunks = graph(await compile(output));
  checkGraph(chunks);
  const assets = files(output);
  const scripts = inventory(assets);
  for (const { file, id } of scripts) checkSource(readFileSync(resolve(output, file), "utf8"), id);
  return { scripts, chunks };
}

export async function chunksBuild() {
  const record = await build(resolve("chunks"));
  deepStrictEqual(await build(resolve("chunks-repeat")), record);
  writeFileSync("chunks.json", JSON.stringify(record));
  return record;
}

if (import.meta.main) {
  const record = await chunksBuild();
  const extra = { file: "other.js", bytes: 0, sha256: "" };
  throws(() => inventory([...files("chunks"), extra]), /unlisted/);
  throws(() => inventory(files("chunks").map((asset) => ({ ...asset, sha256: "" }))), /unreviewed/);
  const card = readFileSync("chunks/603.js", "utf8");
  throws(() => checkSource(`${card};fetch("other.js")`, 603), /alternate loader/);
  throws(() => checkSource(`${card};t.e(999)`, 603), /unexpected child request/);
  console.log(JSON.stringify(record));
}
