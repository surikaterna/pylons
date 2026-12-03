import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import webpack from "webpack";

async function bundleRemote(context: string, output: string, filename: string, container: string) {
  const library = { type: "var", name: container };
  const compiler = webpack({
    context,
    target: "web",
    mode: "production",
    devtool: false,
    entry: {},
    optimization: { minimize: false },
    output: { path: output, filename, publicPath: "", library },
    plugins: [
      new webpack.optimize.LimitChunkCountPlugin({ maxChunks: 1 }),
      new webpack.container.ModuleFederationPlugin({
        name: container,
        filename,
        library,
        exposes: { "./factory": "./entry.js" },
      }),
    ],
  });
  await new Promise<void>((complete, fail) => {
    compiler.run((error, stats) =>
      compiler.close((closed) => {
        if (error || closed || !stats || stats.hasErrors()) fail(error ?? closed ?? new Error(stats?.toString("errors-only") ?? "Missing webpack output"));
        else if (stats.compilation.chunks.size !== 1) fail(new Error("Expected one executable chunk"));
        else complete();
      }),
    );
  });
}

export async function buildRemote(entry: string, output: string, filename: string, container: string) {
  if (Bun.version !== "1.4.2" || webpack.version !== "5.106.2") throw new Error("Use pinned Bun 1.4.2 and webpack 5.106.2");
  if (!/^[A-Za-z0-9_-]+\.js$/.test(filename) || !/^[A-Za-z_$][\w$]*$/.test(container)) throw new Error("Supply a JS basename and MF global name");
  const stage = await mkdtemp("/tmp/opencode/pylons-author-stage-");
  try {
    const build = await Bun.build({ entrypoints: [resolve(entry)], naming: "entry.js", outdir: stage, target: "browser", minify: true });
    if (!build.success || build.outputs.length !== 1) throw new Error(`Author compilation failed: ${build.logs.join("\n")}`);
    await mkdir(output);
    await bundleRemote(stage, resolve(output), filename, container);
    const files = await readdir(output);
    if (files.length !== 1 || files[0] !== filename) throw new Error("Expected only the MF entry script");
    const artifact = join(output, filename);
    const bytes = await Bun.file(artifact).bytes();
    console.log(`MF release ${filename} ${bytes.length} bytes sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`);
    return artifact;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [entry, output, filename, container, extra] = process.argv.slice(2);
  if (!entry || !output || !filename || !container || extra) {
    throw new Error("Usage: bun tools/build-remote.ts <author handler.ts> <new output directory> <remote.js> <MF global name>");
  }
  await buildRemote(entry, output, filename, container);
}
