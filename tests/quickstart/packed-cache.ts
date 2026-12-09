import assert from "node:assert/strict";
import { cp, lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { capture } from "../../scripts/pack-check.js";

async function copyRegistryEntry(source: string, target: string, resolution: string) {
  const match = /^((?:@[\w-]+\/)?[\w-][\w.-]*)@(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.exec(resolution);
  assert.ok(match, `Unsupported registry cache resolution: ${resolution}`);
  const [, name, version] = match;
  // Pinned Bun's unpacked registry entry; no package indexes, tarball aliases or cached resolution metadata.
  const key = `${resolution}@@@1`;
  const input = join(source, key);
  const entry = await lstat(input, { throwIfNoEntry: false });
  if (!entry) return; // Bun handles platform optional entries and rejects missing required ones offline.
  assert.ok(entry.isDirectory(), `Expected registry cache directory: ${resolution}`);
  assert.equal(await realpath(input), input, `Unexpected registry cache location: ${resolution}`);
  const entries = await readdir(input, { recursive: true, withFileTypes: true });
  assert.ok(
    entries.every((entry) => entry.isFile() || entry.isDirectory()),
    `Unsupported registry cache member: ${resolution}`,
  );
  const metadata: unknown = await Bun.file(join(input, "package.json")).json();
  assert.ok(metadata && typeof metadata === "object" && "name" in metadata && "version" in metadata);
  assert.equal(metadata.name, name);
  assert.equal(metadata.version, version);
  const output = join(target, key);
  await mkdir(dirname(output), { recursive: true });
  await cp(input, output, { recursive: true, force: false, errorOnExist: true });
}

export async function stageRegistryCache(cwd: string, target: string, resolutions: readonly string[]) {
  await mkdir(target);
  if (resolutions.length === 0) return;
  const source = await realpath(capture([process.execPath, "pm", "cache"], cwd).trim());
  for (const resolution of new Set(resolutions)) await copyRegistryEntry(source, target, resolution);
}

export function installFromCache(cwd: string, cache: string, timeout = 60_000) {
  // Bun 1.4.2 gives the environment precedence over --cache-dir. The parent cache is only a staging source.
  return Bun.spawnSync(["unshare", "-Urn", process.execPath, "install", "--offline", "--frozen-lockfile", "--ignore-scripts"], {
    cwd,
    env: { ...process.env, BUN_INSTALL_CACHE_DIR: cache },
    timeout,
  });
}
