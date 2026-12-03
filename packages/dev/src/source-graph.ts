import { dirname, join, relative, resolve } from "node:path";
import { ImportType, init, parse } from "es-module-lexer";
import { transformWithEsbuild, type Plugin as VitePlugin } from "vite";
import { isInside } from "./files.js";
import { localImport, type Plugin, type Snapshot } from "./plugins.js";

// Vite's own config discovery must not start in an author directory.
export const toolRoot = join(import.meta.dir, "..");

function compilerInput(source: string, id: string, path: string) {
  if (/sourceMappingURL\s*=/.test(source)) throw new Error("Author sourceMappingURL directives are not supported");
  return transformWithEsbuild(source, id, {
    loader: path.endsWith(".ts") ? "ts" : "js",
    tsconfigRaw: "{}",
    charset: "utf8",
    legalComments: "none",
    target: "es2022",
    supported: { "import-attributes": true },
    format: "esm",
  });
}

function resolveSource(plugin: Plugin, ids: ReadonlyMap<string, string>, importer: string, specifier: string): string {
  const path = resolve(dirname(importer), specifier);
  if (specifier === "./package.json" && path === join(plugin.directory, "package.json")) {
    const id = ids.get(path);
    if (id !== undefined) return id;
  }
  if (!localImport(specifier)) throw new Error(`Not a local source import: ${specifier}`);
  const tsPath = path.replace(/\.js$/, ".ts");
  if (!isInside(plugin.directory, path) && !plugin.shared.includes(path) && !plugin.shared.includes(tsPath)) {
    throw new Error(`Import escapes plugin directory: ${specifier}`);
  }
  const id = ids.get(path) ?? ids.get(tsPath);
  if (id === undefined) throw new Error(`Cannot resolve local source: ${specifier}`);
  return id;
}

async function validate(code: string, resolveImport: (specifier: string) => string): Promise<void> {
  await init;
  const [imports] = parse(code);
  // Guard both parsed syntax and the text scanned by Vite's asset/glob hooks.
  if (code.includes("import.meta") || imports.some(({ t }) => t === ImportType.ImportMeta)) {
    throw new Error("import.meta and Vite asset/worker/glob transforms are not supported");
  }
  for (const { t, n, a, at } of imports) {
    const literal = t === ImportType.Static || t === ImportType.Dynamic;
    const ownJson = t === ImportType.Static && n === "./package.json" && at?.length === 1 && at[0]?.[0] === "type" && at[0][1] === "json";
    if (!literal || n === undefined || (n === "./package.json" ? !ownJson : a !== -1)) {
      throw new Error("Expected a self-contained ESM factory: only literal source imports and static own-package JSON are supported");
    }
    resolveImport(n);
  }
}

export function sourceGraph(plugin: Plugin, snapshot: Snapshot) {
  const paths = new Map<string, string>();
  const ids = new Map<string, string>();
  for (const path of snapshot.modules.keys()) {
    // Plain JS IDs keep Vite's extension and query dispatch independent of author filenames.
    const id = join(toolRoot, `.pylons-snapshot/${ids.size}.js`);
    paths.set(id, path);
    ids.set(path, id);
  }
  const entry = ids.get(plugin.entry);
  if (entry === undefined) throw new Error(`Missing entry in snapshot: ${plugin.entry}`);
  const resolveImport = (path: string, specifier: string) => resolveSource(plugin, ids, path, specifier);
  const input: VitePlugin = {
    name: "pylons-local-source",
    enforce: "pre",
    resolveId(specifier, importer) {
      if (importer === undefined && specifier === entry) return entry;
      const path = importer === undefined ? undefined : paths.get(importer);
      if (path === undefined) throw new Error(`Unexpected importer: ${importer}`);
      return resolveImport(path, specifier);
    },
    async load(id) {
      const path = paths.get(id);
      const source = path === undefined ? undefined : snapshot.modules.get(path);
      if (path === undefined || source === undefined) throw new Error(`Unexpected module: ${id}`);
      // Keep package data out of Vite's text-scanning import.meta and asset hooks.
      if (path === join(plugin.directory, "package.json")) return `export default JSON.parse(${JSON.stringify(source).replaceAll(".", "\\u002e")});`;
      try {
        const { code, map } = await compilerInput(source, id, path);
        await validate(code, (specifier) => resolveImport(path, specifier));
        return { code, map };
      } catch (cause) {
        const message = cause instanceof Error ? cause.message.replaceAll(id, path) : String(cause);
        throw new Error(`${relative(plugin.directory, path)}: ${message}`, { cause });
      }
    },
  };
  function mappedSource(source: string, mapFile: string): string {
    const path = paths.get(resolve(dirname(mapFile), source));
    if (path === undefined) throw new Error(`Unexpected source in map: ${source}`);
    const name = relative(plugin.mapRoot, path).split("/").map(encodeURIComponent).join("/");
    return `pylons-source:///${plugin.metadata.name}/${name}`;
  }
  return { entry, input, mappedSource };
}
