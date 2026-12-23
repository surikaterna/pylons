import { deepStrictEqual, equal, ok, throws } from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";
import webpack from "webpack";

type Plugin = "card" | "search" | "lookup";
const react = { import: false, singleton: true, requiredVersion: "19.2.8", strictVersion: true } as const;
const label = { requiredVersion: "1.0.0", strictVersion: true };

function sharing(plugin: Plugin, explicit: boolean, consumerOnly = false) {
  if (!explicit || plugin === "lookup") return {};
  return {
    react,
    "react/jsx-runtime": react,
    "customer-label": plugin === "card" && !consumerOnly ? { ...label, version: "1.0.0" } : { ...label, import: false as const },
  };
}

export type Producer = (options: {
  name: Plugin;
  filename: string;
  exposes: Record<string, string>;
  shared: ReturnType<typeof sharing>;
}) => webpack.WebpackPluginInstance;

export function identityShares(plugin: "card" | "search", consumerOnly = false) {
  return Object.fromEntries(Object.entries(sharing(plugin, true, consumerOnly)).map(([key, config]) => [key, { ...config, eager: true }] as const));
}

export const aliases = { "customer-label$": resolve("compiled/fixtures/label.js") };

export type Control = "privateLabel" | "privateReact";

function singleShares(plugin: "card" | "search", profile: Control | "identity" | "consumer") {
  if (profile === "privateReact") return {};
  const shares = identityShares(plugin, profile === "consumer");
  if (profile === "privateLabel") return Object.fromEntries(Object.entries(shares).filter(([key]) => key !== "customer-label"));
  return shares;
}

export function build(plugin: Plugin, explicit: boolean, output: string, producer?: Producer | "identity" | "consumer" | Control) {
  const single = typeof producer === "string";
  const enhanced = typeof producer === "function";
  const options = {
    name: plugin,
    filename: "entry.js",
    exposes: { "./customer": `./${plugin}.js`, ...(single ? { "./identity": "./identity.js" } : {}) },
    shared: sharing(plugin, explicit),
  };
  const shared = single && plugin !== "lookup" ? singleShares(plugin, producer) : options.shared;
  const container = enhanced ? producer(options) : new webpack.container.ModuleFederationPlugin({ ...options, shared });
  return compileWebpack({
    context: resolve("compiled/fixtures"),
    mode: "production",
    // Measure the unminified Enhanced runtime above webpack's default 244 KiB hint.
    performance: enhanced ? { maxAssetSize: 300000, maxEntrypointSize: 300000 } : {},
    target: "web",
    entry: {},
    devtool: false,
    optimization: { minimize: single, concatenateModules: false },
    resolve: { alias: aliases },
    output: { path: output, uniqueName: plugin, publicPath: "", ...(single ? { chunkLoading: false } : {}) },
    plugins: [...(single ? [new webpack.optimize.LimitChunkCountPlugin({ maxChunks: 1 })] : []), container],
  });
}

export function compileWebpack(config: webpack.Configuration) {
  const compiler = webpack(config);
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

export function graph({ chunks, chunkGraph, requestShortener }: webpack.Compilation) {
  return Array.from(chunks, (chunk) => {
    const modules = Array.from(chunkGraph.getChunkModulesIterable(chunk)).filter((item) => item.type !== "runtime");
    const runtime = Array.from(chunkGraph.getChunkRuntimeModulesIterable(chunk));
    const children = Array.from(chunk.groupsIterable).flatMap((group) => group.getChildren().flatMap((child) => child.chunks.map((target) => target.id)));
    return {
      id: chunk.id,
      files: [...chunk.files],
      children: [...new Set(children)].sort(),
      modules: modules.map((item) => item.readableIdentifier(requestShortener)).sort(),
      runtimeEstimate: runtime.reduce((sum, item) => sum + item.size(), 0),
    };
  });
}

export function files(output: string) {
  return readdirSync(output)
    .sort()
    .map((file) => {
      const bytes = readFileSync(resolve(output, file));
      return { file, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    });
}

export function checkSharing(plugin: Plugin, modules: string[], profile?: "enhanced" | "identity" | "consumer") {
  const single = profile === "identity" || profile === "consumer";
  const contributes = plugin === "card" && profile !== "consumer";
  const bundled = modules.filter((name) => name.includes("/node_modules/react/"));
  if (bundled.length) throw Error(`${plugin}: bundled React; check import:false and exact JSX subpath: ${bundled.join(", ")}`);
  const consume = "consume shared module (default)";
  const expected = ["container entry", `./${plugin}.js`];
  if (plugin !== "lookup") {
    expected.push(`${consume} react@=19.2.8 (strict) (singleton)`, `${consume} react/jsx-runtime@=19.2.8 (strict) (singleton)`);
    expected.push(`${consume} customer-label@=1.0.0 (strict)${contributes ? " (fallback: ./label.js)" : ""}`);
  }
  if (plugin === "card") expected.push("./detail.js");
  if (contributes) expected.push("./label.js", "provide shared module (default) customer-label@1.0.0 = ./label.js");
  // Enhanced's readable identifiers misformat version strings. Check the real consume mapping separately.
  const identity = (name: string) => (profile === "enhanced" && name.startsWith(consume) ? name.replace(/@\S+ /, " ") : name);
  if (single) expected.push("./identity.js");
  const wanted = expected.map((name) => (single && name.startsWith(consume) ? `${name} (eager)` : identity(name)));
  deepStrictEqual(modules.map(identity).sort(), wanted.sort(), `${plugin}: unexpected share, fallback or bundled module`);
}

function checkGraph(plugin: Plugin, explicit: boolean, chunks: ReturnType<typeof graph>, enhanced: boolean) {
  const entry = chunks.find((chunk) => chunk.files.includes("entry.js"));
  const exposed = chunks.find((chunk) => chunk.modules.includes(`./${plugin}.js`));
  ok(entry && exposed && entry.children.includes(exposed.id), `${plugin}: missing container → exposed chunk`);
  const lazy = chunks.find((chunk) => chunk.modules.includes("./detail.js"));
  if (plugin === "card") {
    ok(lazy && lazy !== exposed && exposed.children.includes(lazy.id) && !entry.children.includes(lazy.id), "expected lazy card → detail only");
  } else equal(lazy, undefined);
  const modules = chunks.flatMap((chunk) => chunk.modules);
  if (enhanced) {
    const runtime = entry.modules.filter((name) => /node_modules\/(@module-federation\/|\.federation\/entry\.)/.test(name));
    ok(runtime.some((name) => name.includes("/webpack-bundler-runtime/")));
    const application = modules.filter((name) => !runtime.includes(name));
    return checkSharing(plugin, application, "enhanced");
  }
  if (explicit || plugin === "lookup") return checkSharing(plugin, modules);
  throws(() => checkSharing(plugin, modules), /bundled React/);
  for (const file of ["react.production.js", "react-jsx-runtime.production.js"]) {
    ok(
      modules.some((name) => name.endsWith(`/react/cjs/${file}`)),
      `${plugin}: missing private ${file}`,
    );
  }
  ok(modules.includes("./label.js") && !modules.some((name) => name.includes("shared module")));
}

export async function inventory(plugin: Plugin, explicit: boolean, producer?: Producer) {
  const name = `${plugin}-${producer ? "enhanced" : explicit ? "explicit" : "private"}`;
  const output = resolve(name);
  const chunks = graph(await build(plugin, explicit, output, producer));
  const assets = files(output);
  const repeat = resolve(`${name}-repeat`);
  deepStrictEqual(graph(await build(plugin, explicit, repeat, producer)), chunks);
  deepStrictEqual(files(repeat), assets);
  deepStrictEqual(
    chunks.flatMap((chunk) => chunk.files).sort(),
    assets.map(({ file }) => file),
  );
  const imports = new Bun.Transpiler({ loader: "js" }).scanImports(readFileSync(`compiled/fixtures/${plugin}.js`));
  console.log(name, JSON.stringify({ imports, chunks, assets }));
  checkGraph(plugin, explicit, chunks, Boolean(producer));
  return assets;
}

ok(/^\/var\/tmp\/customer-author\.\w+\/experiments\/customer-workspace\/federation$/.test(cwd()), "use check.sh inventory");
equal(webpack.version, "5.106.2");
if (import.meta.main) {
  for (const plugin of ["card", "search", "lookup"] as const) {
    const shared = await inventory(plugin, true);
    const control = await inventory(plugin, false);
    if (plugin === "lookup") deepStrictEqual(shared, control);
  }
}
