import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { type PluginDefinition, parsePluginPackage } from "@pylons/contracts";
import { depthLimit, entries, isInside, pruned, readBounded } from "./files.js";
import { select } from "./select.js";

export type Metadata = { name: string; version: string; definition: PluginDefinition };
export type AuthorLayout = { entry: string; sharedSources: readonly string[] };
export type Plugin = { directory: string; metadata: Metadata; manifest: string; entry: string; shared: readonly string[]; mapRoot: string };
export type Snapshot = { stamp: string; modules: ReadonlyMap<string, string> };

const defaultLayout: AuthorLayout = { entry: "src/factory.ts", sharedSources: [] };

export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function metadata(raw: string, directory: string): Metadata {
  const doc: unknown = JSON.parse(raw);
  if (!object(doc) || doc.private !== true || doc.type !== "module") throw new Error(`Expected private ESM package: ${directory}`);
  const parsed = parsePluginPackage(doc);
  if (!parsed.success) throw new Error(`Invalid portable package.json#pylons: ${directory}: ${JSON.stringify(parsed.error.issues)}`);
  const definition = parsed.data;
  return { name: definition.identity.pluginId, version: definition.identity.definitionVersion, definition };
}

function sharedPaths(root: string, layout: AuthorLayout, directories: string[]): string[] {
  const paths = layout.sharedSources.map((name) => join(root, name));
  if (paths.length > 8 || paths.some((path) => !isInside(root, path) || directories.some((directory) => path === directory || isInside(directory, path)))) {
    throw new Error("Shared tooling inputs must stay outside selected packages and inside the root");
  }
  return paths;
}

export async function discover(rootInput: string, inputs: string[], layout = defaultLayout): Promise<Plugin[]> {
  const root = resolve(rootInput);
  const directories = await select(root, inputs);
  const shared = sharedPaths(root, layout, directories);
  const used = new Set<string>();
  const result: Plugin[] = [];
  for (const directory of directories) {
    if (directories.some((other) => isInside(other, directory))) throw new Error(`Nested selected packages: ${directory}`);
    const manifest = (await readBounded(join(directory, "package.json"), 16384)).toString("utf8");
    const data = metadata(manifest, directory);
    if (used.has(data.name)) throw new Error(`Conflicting npm plugin ID: ${data.name}`);
    used.add(data.name);
    result.push({ directory, metadata: data, manifest, entry: join(directory, layout.entry), shared, mapRoot: shared.length ? root : directory });
  }
  return result;
}

type Scan = { remaining: number; bytes: number; modules: Map<string, string> };

async function addModule(scan: Scan, path: string): Promise<void> {
  const bytes = await readBounded(path, Math.min(256 * 1024, scan.bytes));
  scan.bytes -= bytes.length;
  scan.modules.set(path, new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

async function readModules(scan: Scan, dir: string, depth: number): Promise<void> {
  if (depth > depthLimit) throw new Error("Source tree exceeds depth limit");
  for (const item of await entries(dir, scan)) {
    const path = join(dir, item.name);
    if (item.isSymbolicLink()) throw new Error(`Symlink in plugin source tree: ${path}`);
    if (item.isDirectory()) await readModules(scan, path, depth + 1);
    else if (/\.(?:ts|js|mjs)$/.test(item.name)) await addModule(scan, path);
  }
}

export async function snapshot(plugin: Plugin): Promise<Snapshot> {
  const { directory, manifest } = plugin;
  if ((await realpath(directory)) !== directory) throw new Error("Plugin directory no longer has a real path");
  if ((await readBounded(join(directory, "package.json"), 16384)).toString("utf8") !== manifest) {
    throw new Error("package.json changed; restore it or restart for new metadata");
  }
  const modules = new Map([[join(directory, "package.json"), manifest]]);
  const scan = { remaining: 512, bytes: 1024 * 1024 - Buffer.byteLength(manifest), modules };
  await readModules(scan, directory, 0);
  for (const path of plugin.shared) {
    if ((await realpath(path)) !== path) throw new Error(`Shared source must have a real path: ${path}`);
    await addModule(scan, path);
  }
  if (!modules.has(plugin.entry)) throw new Error(`Missing entry: ${plugin.entry}`);
  const hash = createHash("sha256");
  for (const [path, source] of modules) hash.update(JSON.stringify([relative(plugin.mapRoot, path), source]));
  return { stamp: hash.digest("hex"), modules };
}

export function localImport(specifier: string): boolean {
  return (
    /^\.\.?\//.test(specifier) &&
    /\.(?:ts|js|mjs)$/.test(specifier) &&
    !/[\\?#\0]/.test(specifier) &&
    !specifier.split("/").some((part) => part !== "." && part !== ".." && pruned(part))
  );
}
