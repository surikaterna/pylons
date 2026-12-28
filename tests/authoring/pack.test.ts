import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import manifest from "../../packages/authoring/manifest.json" with { type: "json" };
import { checkAuthoringManifest } from "../../scripts/pack-authoring.js";

test("private template rejects metadata, surface and dependency drift", () => {
  checkAuthoringManifest(manifest);
  for (const change of [
    { private: false },
    { version: "0.1.0" },
    { license: "ISC" },
    { repository: { ...manifest.repository, directory: "packages/core" } },
    { files: [...manifest.files, "src"] },
    { scripts: { prepare: "true" } },
    { exports: { ...manifest.exports, ".": { import: "./compiler/index.js" } } },
    { exports: { ...manifest.exports, "./*": "./*" } },
    { exports: { ...manifest.exports, "./compiler": { import: "./compiler/index.js", types: "./compiler/index.d.ts" } } },
    { dependencies: { ...manifest.dependencies, typescript: "^5.9.3" } },
    { dependencies: { ...manifest.dependencies, "@pylons/contracts": "workspace:*" } },
    { dependencies: { ...manifest.dependencies, "@pylons/core": "0.1.0-rc.2" } },
  ]) {
    expect(() => checkAuthoringManifest({ ...manifest, ...change })).toThrow();
  }
});

test("direct builder rejects installed dependency name and version drift before compilation", () => {
  const dir = mkdtempSync("/var/tmp/pylons-pack-pins.");
  try {
    cpSync("scripts/pack-authoring.ts", `${dir}/scripts/pack-authoring.ts`);
    cpSync("packages/authoring/src/source.ts", `${dir}/packages/authoring/src/source.ts`);
    for (const [name, version] of Object.entries(manifest.dependencies)) {
      mkdirSync(`${dir}/node_modules/${name}`, { recursive: true });
      writeFileSync(`${dir}/node_modules/${name}/package.json`, JSON.stringify({ name, version }));
    }
    // Allow the source module to load, but provide no compiler executable.
    cpSync("node_modules/typescript/lib/typescript.js", `${dir}/node_modules/typescript/index.js`);
    const probe = (pkg: string, name: string, version: string, expected: string) => {
      writeFileSync(`${dir}/node_modules/${pkg}/package.json`, JSON.stringify({ name, version }));
      const code = `import assert from "node:assert/strict";
        import { withAuthoringPack } from "./scripts/pack-authoring.ts";
        await assert.rejects(withAuthoringPack(() => {}), { message: ${JSON.stringify(expected)} });`;
      execFileSync(process.execPath, ["--no-install", "-e", code], { cwd: dir });
    };
    for (const [name, version] of Object.entries(manifest.dependencies)) {
      const drift = name === "typescript" ? "5.9.2" : "0.1.0-rc.3";
      probe(name, name, drift, `Expected installed version ${name}@${version}`);
      probe(name, "wrong-name", version, `Expected installed package ${name}`);
      writeFileSync(`${dir}/node_modules/${name}/package.json`, JSON.stringify({ name, version }));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
