import { init, parse } from "es-module-lexer";
import { build } from "vite";
import type { Plugin, Snapshot } from "./plugins.js";
import { artifactLimit } from "./session.js";
import { sourceGraph, toolRoot } from "./source-graph.js";

export async function produce(plugin: Plugin, snapshot: Snapshot): Promise<string> {
  const { entry, input, mappedSource } = sourceGraph(plugin, snapshot);
  const built = await build({
    root: toolRoot,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: "silent",
    plugins: [input],
    esbuild: false,
    build: {
      write: false,
      minify: false,
      modulePreload: false,
      commonjsOptions: { include: [] },
      dynamicImportVarsOptions: { exclude: /.*/ },
      sourcemap: "inline",
      lib: { entry, formats: ["es"], fileName: () => "factory.js" },
      rollupOptions: {
        onwarn: (warning) => {
          throw new Error(warning.message);
        },
        output: {
          inlineDynamicImports: true,
          sourcemapPathTransform: mappedSource,
        },
      },
    },
  });
  const result = Array.isArray(built) && built.length === 1 ? built[0] : built;
  if (!result || !("output" in result) || result.output.length !== 1) throw new Error("Expected one Vite output");
  const chunk = result.output[0];
  if (chunk?.type !== "chunk" || !chunk.isEntry || chunk.fileName !== "factory.js" || !chunk.map || chunk.referencedFiles.length) {
    throw new Error("Expected a mapped factory.js entry with no assets");
  }
  await init;
  const [imports, exports] = parse(chunk.code);
  if (imports.length !== 0 || !exports.some(({ n }) => n === "factory")) throw new Error("Expected a self-contained ESM factory without import edges");
  if (!chunk.code.includes("//# sourceMappingURL=data:application/json") || Buffer.byteLength(chunk.code) > artifactLimit) {
    throw new Error("Missing inline source map or artifact exceeds byte limit");
  }
  return chunk.code;
}
