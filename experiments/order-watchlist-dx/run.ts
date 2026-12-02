import { access, copyFile, cp, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";

const source = import.meta.dir;
const root = resolve(source, "../..");
const tools = join(root, "node_modules");

function run(cwd: string, args: string[], env = process.env) {
  const result = Bun.spawnSync([process.execPath, ...args], { cwd, env, stdout: "inherit", stderr: "inherit" });
  if (!result.success) throw new Error(`bun ${args.join(" ")} failed: ${result.signalCode ?? result.exitCode}`);
}

async function install(scratch: string, cache: string) {
  const manifest = join(scratch, "package.json");
  const lock = join(scratch, "bun.lock");
  await copyFile(join(source, "author/package.json.in"), manifest);
  await copyFile(join(source, "fixture/bun.lock"), lock);
  run(scratch, ["install", "--offline", "--frozen-lockfile", "--ignore-scripts"], { ...process.env, BUN_INSTALL_CACHE_DIR: cache });
  const unchanged = async (original: string, copy: string) => (await readFile(join(source, original))).equals(await readFile(copy));
  if (!(await unchanged("author/package.json.in", manifest)) || !(await unchanged("fixture/bun.lock", lock))) {
    throw new Error("Frozen install changed the author manifest or fixture lock");
  }
}

async function wireHost(scratch: string) {
  const modules = join(scratch, "node_modules");
  const packages = join(root, "packages");
  await mkdir(join(modules, "@pylons"));
  for (const name of ["contracts", "core"]) {
    const workspace = join(packages, name);
    await access(join(workspace, "dist/index.js"));
    await symlink(workspace, join(modules, "@pylons", name), "dir");
  }
  const validator = join(packages, "contracts/node_modules/zod");
  await access(join(validator, "package.json"));
  await symlink(validator, join(modules, "zod"), "dir");
}

async function copySources(scratch: string) {
  for (const file of ["handlers.ts", "cli.ts"]) await copyFile(join(source, "author", file), join(scratch, file));
  for (const dir of ["harness", "negative"]) await cp(join(source, dir), join(scratch, dir), { recursive: true });
  await copyFile(join(source, "biome.json"), join(scratch, "biome.json"));
  await mkdir(join(scratch, "tooling"));
  await copyFile(join(source, "run.ts"), join(scratch, "tooling/run.ts"));
  await Bun.write(
    join(scratch, "tsconfig.json"),
    JSON.stringify({
      extends: join(root, "tsconfig.json"),
      compilerOptions: { allowImportingTsExtensions: true, skipLibCheck: false, typeRoots: [join(tools, "@types")] },
      include: ["*.ts", "harness/**/*.ts", "negative/**/*.ts", "tooling/**/*.ts"],
    }),
  );
}

async function walkthrough(scratch: string, cache: string) {
  await install(scratch, cache);
  await wireHost(scratch);
  await copySources(scratch);
  run(scratch, ["harness/generate.ts"]);
  const biome = join(tools, "@biomejs/biome/bin/biome");
  run(scratch, [biome, "check", "--write", "watchlist.generated.ts"]);
  run(scratch, [biome, "check", "."]);
  run(scratch, [join(tools, "typescript/bin/tsc"), "--project", "tsconfig.json"]);
  console.log("strict typecheck passed (including negative fixtures)");
  run(scratch, ["harness/walkthrough.ts"]);
}

if (Bun.version !== "1.4.2") throw new Error("Use pinned Bun 1.4.2");
const cache = process.env.WATCHLIST_IMMER_CACHE_DIR;
if (!cache) throw new Error("Set WATCHLIST_IMMER_CACHE_DIR to the explicitly prepared isolated Immer cache (see README)");
const scratch = await mkdtemp("/tmp/opencode/pylons-order-watchlist-");
try {
  await walkthrough(scratch, resolve(cache));
} finally {
  await rm(scratch, { recursive: true, force: true });
  console.log(`removed scratch ${scratch}`);
}
