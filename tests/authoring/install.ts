import assert from "node:assert/strict";
import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { checkAuthoringManifest } from "../../scripts/pack-authoring.js";

const contracts = "@pylons/contracts";
const rc = "0.1.0-rc.2";
const pins = [
  { name: contracts, version: rc, integrity: "sha512-1nPC/uMS+OKLnFAbrXRgcURqKyRXNzdoh0f6qRWoqgGumEdvSvnocI/hPOc8nU0byCN7LzcazhplWItzif6hzw==" },
  { name: "typescript", version: "5.9.3", integrity: "sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==" },
];

function registry(directory: string) {
  const packages = pins.map(({ name, version, integrity }) => {
    const file = `${name.replace("@pylons/", "")}-${version}.tgz`;
    const bytes = readFileSync(`${directory}/${file}`);
    assert.equal(`sha512-${Bun.SHA512.hash(bytes, "base64")}`, integrity, file);
    return { name, version, integrity, file, bytes };
  });
  const requested = new Set<string>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      const path = decodeURIComponent(new URL(request.url).pathname);
      requested.add(path);
      for (const { name, version, integrity, file, bytes } of packages) {
        if (path === `/${file}`) return new Response(bytes);
        if (path !== `/${name}`) continue;
        const dist = { integrity, tarball: `${server.url.origin}/${file}` };
        return Response.json({ name, versions: { [version]: { name, version, dist } } });
      }
      return new Response(null, { status: 404 });
    },
  });
  const expected = new Set(packages.flatMap(({ name, file }) => [`/${name}`, `/${file}`]));
  const records = packages.map(({ name, version, file, integrity }) => [name, [`${name}@${version}`, `${server.url.origin}/${file}`, {}, integrity]]);
  return { server, requested, expected, records: Object.fromEntries(records) };
}

function inventory(consumer: string) {
  const modules = `${consumer}/node_modules`;
  assert.deepEqual(readdirSync(modules).sort(), ["@pylons", "typescript"]);
  assert.deepEqual(readdirSync(`${modules}/@pylons`).sort(), ["authoring", "contracts"]);
  for (const { name, version } of [...pins, { name: "@pylons/authoring", version: "0.0.0" }]) {
    const path = `${modules}/${name}`;
    assert.equal(realpathSync(path), path);
    const manifest: unknown = JSON.parse(readFileSync(`${path}/package.json`, "utf8"));
    assert(manifest && typeof manifest === "object");
    assert("name" in manifest && manifest.name === name && "version" in manifest && manifest.version === version);
    if (name === "@pylons/authoring") checkAuthoringManifest(manifest);
    else assert(!("dependencies" in manifest));
    assert(!readdirSync(path).includes("node_modules"));
  }
}

export async function install(consumer: string, archive: string, directory: string | undefined) {
  assert(directory && Bun.version === "1.4.2");
  assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
  assert.deepEqual(readdirSync(consumer), []);
  const dependencies = { [contracts]: rc };
  const devDependencies = { "@pylons/authoring": archive };
  writeFileSync(`${consumer}/package.json`, JSON.stringify({ private: true, type: "module", dependencies, devDependencies }));
  const bytes = readFileSync(archive);
  console.log("Private archive SHA-256:", Bun.SHA256.hash(bytes, "hex"));
  const { server, requested, expected, records } = registry(directory);
  try {
    const child = Bun.spawn([process.execPath, "install", "--ignore-scripts", "--registry", server.url.origin], {
      cwd: consumer,
      stdout: "inherit",
      stderr: "inherit",
      timeout: 30000,
    });
    assert.equal(await child.exited, 0);
    assert.deepEqual(requested, expected);
    const edges = { dependencies: { [contracts]: rc, typescript: "5.9.3" } };
    const authoring = [`@pylons/authoring@${archive}`, edges, `sha512-${Bun.SHA512.hash(bytes, "base64")}`];
    assert.deepEqual(Bun.JSONC.parse(readFileSync(`${consumer}/bun.lock`, "utf8")), {
      lockfileVersion: 2,
      configVersion: 1,
      workspaces: { "": { dependencies, devDependencies } },
      packages: { ...records, "@pylons/authoring": authoring },
    });
    inventory(consumer);
  } finally {
    server.stop(true);
  }
}
