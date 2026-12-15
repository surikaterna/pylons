import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { installedGraph, javascriptClosure, validateDeclarationFiles, validateHelperClosure } from "./closure.js";
import { runtimeConsumer, typeConsumer } from "./consumer-fixture.js";
import { abortRuntime, abortTypes } from "./host-consumer-fixture.js";
import { verifyPackages } from "./inventory.js";
import { capture, validateContractsOutput, validateTarContents } from "./pack-check.js";
import { FoundationError } from "./policy.js";
import { main } from "./process.js";
import { preparePackageArchives, releaseArchiveName } from "./release-input.js";

async function verifyArchive(temp: string): Promise<string> {
  const tarball = join(temp, releaseArchiveName("contracts"));
  const contents = capture(["tar", "-tzf", tarball], temp).trim().split("\n");
  validateTarContents(contents);
  const outputs = contents.filter((file) => file.startsWith("package/dist/"));
  for (const file of outputs) validateContractsOutput(capture(["tar", "-xOf", tarball, file], temp));
  console.log(`All ${outputs.length} emitted Contracts JS/declaration files are Zod-free`);
  console.log(
    `Tarball SHA256 ${createHash("sha256")
      .update(await readFile(tarball))
      .digest("hex")}; ${contents.length} files; contents ${JSON.stringify(contents)}`,
  );
  return tarball;
}

async function consumer(root: string, temp: string, tarball: string): Promise<void> {
  const cwd = join(temp, "consumer");
  await mkdir(cwd);
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({ name: "pylons-clean-consumer", private: true, type: "module", dependencies: { "@pylons/contracts": tarball } }),
  );
  console.log(capture([process.execPath, "install", "--offline", "--ignore-scripts", "--production"], cwd));
  console.log(`Installed runtime graph ${JSON.stringify(await installedGraph(cwd))}`);
  await writeFile(join(cwd, "consumer.mjs"), runtimeConsumer("@pylons/contracts"));
  console.log(capture([process.execPath, "consumer.mjs"], cwd));
  await writeFile(join(cwd, "abort.mjs"), abortRuntime);
  console.log(capture([process.execPath, "abort.mjs"], cwd));
  const entries: ("index" | "abort")[] = ["index", "abort"];
  for (const entry of entries) {
    const javascript = await javascriptClosure(join(cwd, `node_modules/@pylons/contracts/dist/${entry}.js`), cwd);
    validateHelperClosure(javascript, entry === "abort" ? "abort" : undefined);
    console.log(`Selected ${entry} JavaScript closure: ${javascript.length} files ${JSON.stringify(javascript)}`);
    await declarations(root, cwd, entry);
  }
}

async function declarations(root: string, cwd: string, entry: "index" | "abort"): Promise<void> {
  await writeFile(join(cwd, "consumer.ts"), entry === "abort" ? abortTypes : typeConsumer);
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
    validateDeclarationFiles(files, "contracts", entry === "abort" ? "abort" : undefined);
    console.log(`Contracts ${entry} strict declarations ${files.length} ${JSON.stringify(command)} ${JSON.stringify(files)}`);
  }
}

await main(async () => {
  const root = process.cwd();
  const paths = await verifyPackages(root);
  if (!paths.includes(join(root, "packages/contracts/package.json"))) throw new FoundationError("Actual contracts manifest required");
  if (!(await lstat("/tmp/opencode")).isDirectory()) throw new FoundationError("Verified temporary parent required");
  const temp = await mkdtemp("/tmp/opencode/pylons-contracts-pack-");
  try {
    await preparePackageArchives(root, temp, ["contracts"], process.argv.slice(2));
    await consumer(root, temp, await verifyArchive(temp));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  console.log("Actual Bun tarball, clean ESM/ES2022 consumers and installed/selected closures passed; NOT registry publication.");
});
