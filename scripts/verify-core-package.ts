import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { installedGraph, javascriptClosure, validateDeclarationFiles, validateHelperClosure } from "./closure.js";
import { coreLocalRuntimeConsumer, coreLocalTypeConsumer, corePackedRuntimeConsumer, corePlanWorker, coreTypeConsumer } from "./core-consumer-fixture.js";
import { hostRuntime, hostTypes } from "./host-consumer-fixture.js";
import { verifyPackages } from "./inventory.js";
import { capture, validateTarContents } from "./pack-check.js";
import { FoundationError } from "./policy.js";
import { main } from "./process.js";
import { preparePackageArchives, releaseArchiveName } from "./release-input.js";

async function verifyArchive(temp: string, name: "contracts" | "core"): Promise<string> {
  const tarball = join(temp, releaseArchiveName(name));
  const contents = capture(["tar", "-tzf", tarball], temp).trim().split("\n");
  validateTarContents(contents);
  console.log(
    `${name} SHA256 ${createHash("sha256")
      .update(await readFile(tarball))
      .digest("hex")}; ${contents.length} files; ${JSON.stringify(contents)}`,
  );
  return tarball;
}

function includesLocalDebug(files: readonly string[]): boolean {
  return files.some((path) => /\/@pylons\/core\/dist\/local-(debug|plan)\./.test(path));
}

const types = { index: coreTypeConsumer, "local-debug": coreLocalTypeConsumer, host: hostTypes };

async function declarations(root: string, cwd: string, entry: keyof typeof types): Promise<void> {
  await writeFile(join(cwd, "consumer.ts"), types[entry]);
  await writeFile(
    join(cwd, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        lib: ["ES2022"],
        types: [],
        strict: true,
        skipLibCheck: false,
        noEmit: true,
        module: "NodeNext",
        moduleResolution: "NodeNext",
      },
      files: ["consumer.ts"],
    }),
  );
  const compiler = [process.execPath, join(root, "node_modules/typescript/bin/tsc"), "--project", "tsconfig.json", "--listFiles"];
  for (const command of [compiler, [...compiler, "--module", "ESNext", "--moduleResolution", "Bundler"]]) {
    const files = capture(command, cwd).trim().split("\n");
    validateDeclarationFiles(files, "core", entry === "host" ? "host" : undefined);
    if (includesLocalDebug(files) !== (entry === "local-debug")) throw new FoundationError("Unexpected local debug declaration closure");
    console.log(`Core ${entry} strict declarations ${files.length} ${JSON.stringify(command)} ${JSON.stringify(files)}`);
  }
}

async function installSeparateContracts(cwd: string, contracts: string): Promise<void> {
  const separate = join(cwd, "separate");
  await mkdir(separate);
  await writeFile(join(separate, "package.json"), JSON.stringify({ private: true, dependencies: { "@pylons/contracts": contracts } }));
  capture([process.execPath, "install", "--offline", "--ignore-scripts"], separate);
}

async function consumer(root: string, temp: string): Promise<void> {
  const contracts = await verifyArchive(temp, "contracts");
  const core = await verifyArchive(temp, "core");
  const cwd = join(temp, "consumer");
  await mkdir(cwd);
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({
      name: "pylons-core-clean-consumer",
      private: true,
      type: "module",
      dependencies: { "@pylons/core": core },
      overrides: { "@pylons/contracts": contracts },
    }),
  );
  console.log(capture([process.execPath, "install", "--offline", "--ignore-scripts"], cwd));
  console.log(`Core installed graph ${JSON.stringify(await installedGraph(cwd, "core"))}`);
  await installSeparateContracts(cwd, contracts);
  await writeFile(join(cwd, "worker.mjs"), corePlanWorker);
  await writeFile(join(cwd, "consumer.mjs"), corePackedRuntimeConsumer);
  console.log(capture([process.execPath, "consumer.mjs"], cwd));
  await writeFile(join(cwd, "local.mjs"), coreLocalRuntimeConsumer);
  console.log(capture([process.execPath, "local.mjs"], cwd));
  await writeFile(join(cwd, "host.mjs"), hostRuntime);
  console.log(capture([process.execPath, "host.mjs"], cwd));
  const entries: (keyof typeof types)[] = ["index", "local-debug", "host"];
  for (const entry of entries) {
    await declarations(root, cwd, entry);
    const graph = await javascriptClosure(join(cwd, `node_modules/@pylons/core/dist/${entry}.js`), cwd, "core");
    validateHelperClosure(graph, entry === "host" ? "host" : undefined);
    if (includesLocalDebug(graph) !== (entry === "local-debug")) throw new FoundationError("Unexpected local debug JS closure");
    console.log(`Core ${entry} JavaScript ${graph.length} ${JSON.stringify(graph)}`);
  }
  if (process.env.PYLONS_MEASURE_HOST === "1") {
    console.log(capture([process.execPath, join(root, "scripts/measure-host-consumer-fixture.ts"), contracts, core], cwd));
  }
}

await main(async () => {
  const root = process.cwd();
  await verifyPackages(root);
  if (!(await lstat("/tmp/opencode")).isDirectory()) throw new FoundationError("Verified temporary parent required");
  const temp = await mkdtemp("/tmp/opencode/pylons-core-pack-");
  try {
    await preparePackageArchives(root, temp, ["contracts", "core"], process.argv.slice(2));
    await consumer(root, temp);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  console.log("Core actual sibling tarballs and strict neutral consumers passed; NOT registry proof.");
});
