import { deepStrictEqual, ok } from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";
import { buildArtifact } from "../../../../build-artifact.ts";
import { container, filename, maximumBytes, pin } from "./operator.ts";
import { verify } from "./verify.ts";

const entry = resolve("artifacts/remote.ts");

async function closure() {
  const build = await Bun.build({ entrypoints: [entry], naming: "handler.js", target: "browser", minify: true, metafile: true });
  const [script] = build.outputs;
  ok(build.success && script && build.outputs.length === 1 && build.metafile);
  const inputs = Object.keys(build.metafile.inputs).map((path) => resolve(path));
  deepStrictEqual(inputs.sort(), [entry, resolve("ui/editor.ts")]);
  deepStrictEqual(
    Object.values(build.metafile.outputs).map(({ imports, exports }) => ({ imports, exports })),
    [{ imports: [], exports: ["factory"] }],
  );
  return Buffer.from(await script.arrayBuffer());
}

async function build(round: string) {
  const compiled = await closure();
  const slugScratch = resolve(`artifacts/${round}`);
  mkdirSync(slugScratch);
  const artifact = await buildArtifact({ entry, output: `${slugScratch}/public`, filename, container, slugScratch });
  deepStrictEqual(readFileSync(`${slugScratch}/author-stage/handler.js`), compiled);
  const bytes = readFileSync(artifact);
  ok(bytes.length > 0 && bytes.length <= maximumBytes);
  deepStrictEqual({ bytes: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") }, pin);
  return bytes;
}

if (!/^\/var\/tmp\/customer-author\.\w+\/experiments\/customer-workspace\/composition$/.test(cwd())) throw Error("use check.sh artifacts");
const bytes = await build("release");
deepStrictEqual(bytes, await build("repeat"));
await verify(bytes.toString("utf8"));
console.log("Pinned editor MF bridge passed: artifacts/remote.ts + ui/editor.ts, no external imports");
