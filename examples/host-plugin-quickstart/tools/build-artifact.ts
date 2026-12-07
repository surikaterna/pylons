import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import webpack from "webpack";

type Release = Readonly<{ entry: string; output: string; filename: string; container: string; slugScratch?: string }>;
type StagedEntry = "handler.js" | "entry.js";

async function bundleRemote(context: string, stagedEntry: StagedEntry, { output, filename, container }: Release) {
  const library = { type: "var", name: container };
  const compiler = webpack({
    context,
    target: "web",
    mode: "production",
    devtool: false,
    entry: {},
    optimization: { minimize: false },
    output: { path: resolve(output), filename, publicPath: "", library },
    plugins: [
      new webpack.optimize.LimitChunkCountPlugin({ maxChunks: 1 }),
      new webpack.container.ModuleFederationPlugin({
        name: container,
        filename,
        library,
        exposes: { "./factory": `./${stagedEntry}` },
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

async function releaseArtifact(stage: string, stagedEntry: StagedEntry, release: Release) {
  const { entry, output, filename } = release;
  const build = await Bun.build({ entrypoints: [resolve(entry)], naming: stagedEntry, outdir: stage, target: "browser", minify: true });
  if (!build.success || build.outputs.length !== 1) throw new Error(`Author compilation failed: ${build.logs.join("\n")}`);
  await mkdir(output);
  await bundleRemote(stage, stagedEntry, release);
  const files = await readdir(output);
  if (files.length !== 1 || files[0] !== filename) throw new Error("Expected only the MF entry script");
  const artifact = join(output, filename);
  const bytes = await Bun.file(artifact).bytes();
  const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  console.log(`MF release ${filename} ${bytes.length} bytes sha256:${digest}`);
  return artifact;
}

export async function buildArtifact(release: Release): Promise<string> {
  const { filename, container, slugScratch } = release;
  if (Bun.version !== "1.4.2" || webpack.version !== "5.106.2") throw new Error("Use pinned Bun 1.4.2 and webpack 5.106.2");
  if (!/^[A-Za-z0-9_-]+\.js$/.test(filename) || !/^[A-Za-z_$][\w$]*$/.test(container)) throw new Error("Supply a JS basename and MF global name");
  // The packed harness removes the successful slug stage from its own scratch.
  const fixedStage = slugScratch === undefined ? undefined : resolve(slugScratch, "author-stage");
  const stage = fixedStage ?? (await mkdtemp("/tmp/opencode/pylons-author-stage-"));
  if (fixedStage !== undefined) await mkdir(fixedStage);
  let completed = false;
  try {
    const artifact = await releaseArtifact(stage, fixedStage === undefined ? "entry.js" : "handler.js", release);
    completed = true;
    return artifact;
  } finally {
    if (!completed || fixedStage === undefined) await rm(stage, { recursive: true, force: true });
  }
}
