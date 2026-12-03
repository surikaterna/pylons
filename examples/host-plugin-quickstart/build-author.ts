import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import webpack from "webpack";
import { mfRelease } from "./mf-release.js";

const filename = "slugify-title.js";

async function federation(context: string, output: string) {
  const library = { type: "var", name: mfRelease.container };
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
        name: mfRelease.container,
        filename,
        library,
        exposes: { [mfRelease.expose]: "./handler.js" },
      }),
    ],
  });
  await new Promise<void>((resolve, reject) => {
    compiler.run((error, stats) =>
      compiler.close((closed) => {
        if (error || closed || !stats || stats.hasErrors()) reject(error ?? closed ?? new Error(stats?.toString("errors-only") ?? "Missing webpack output"));
        else if (stats.compilation.chunks.size !== 1) reject(new Error("Expected one executable chunk"));
        else resolve();
      }),
    );
  });
}

export async function buildAuthor(scratch: string): Promise<string> {
  if (Bun.version !== "1.4.2" || webpack.version !== "5.106.2") throw new Error("Use pinned Bun 1.4.2 and webpack 5.106.2");
  const stage = join(scratch, "author-stage");
  const output = join(scratch, "artifact");
  await mkdir(stage);
  await mkdir(output);
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, "author/slugify-title/handler.ts")],
    outdir: stage,
    target: "browser",
    minify: true,
  });
  if (!build.success || build.outputs.length !== 1) throw new Error(`Author compilation failed: ${build.logs.join("\n")}`);
  await federation(stage, output);
  const files = await readdir(output);
  if (files.length !== 1 || files[0] !== filename) throw new Error("Expected only the MF entry script");
  const artifact = join(output, filename);
  const bytes = await Bun.file(artifact).bytes();
  const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (digest !== mfRelease.digest) throw new Error(`Unapproved author bytes: sha256:${digest}`);
  console.log(`MF release ${filename} ${bytes.length} bytes sha256:${digest}`);
  return artifact;
}
