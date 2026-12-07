import { lstat, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { depthLimit, entries, pruned } from "./files.js";

type Segment = string | Bun.Glob;
type Budget = { remaining: number };

function patternFor(input: string): Segment[] {
  const parts = input.split("/");
  if (
    input.length > 240 ||
    parts.length > depthLimit ||
    parts.some((part) => !/^[a-zA-Z0-9_.*?@-]+$/.test(part) || pruned(part) || (part.includes("**") && part !== "**"))
  ) {
    throw new Error(`Invalid root-relative path or glob: ${input}`);
  }
  return parts.map((part) => (part !== "**" && /[*?]/.test(part) ? new Bun.Glob(part) : part));
}

function advance(pattern: Segment[], positions: number[], name: string): number[] {
  const next = new Set<number>();
  for (const start of positions) {
    for (let cursor = start; cursor < pattern.length; cursor++) {
      const segment = pattern[cursor];
      if (segment === "**") {
        next.add(cursor);
        continue;
      }
      if (segment === name || (segment instanceof Bun.Glob && segment.match(name))) next.add(cursor + 1);
      break;
    }
  }
  return [...next];
}

type Search = { pattern: Segment[]; budget: Budget; matches: Set<string> };

async function scan(search: Search, dir: string, positions: number[], depth: number): Promise<void> {
  const { pattern, budget, matches } = search;
  const selected = positions.some((position) => pattern.slice(position).every((segment) => segment === "**"));
  if (selected && depth !== 0 && (await lstat(join(dir, "package.json"), { throwIfNoEntry: false }))) {
    matches.add(dir);
    if (matches.size > 12) throw new Error("Plugin count exceeds limit");
  }
  const prefixes = positions.filter((position) => position < pattern.length);
  if (prefixes.length === 0) return;
  for (const entry of await entries(dir, budget)) {
    const next = advance(pattern, prefixes, entry.name);
    if (next.length === 0) continue;
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Symlink in selection: ${path}`);
    if (!entry.isDirectory()) continue;
    if (depth >= depthLimit) throw new Error("Selection depth exceeds limit");
    await scan(search, path, next, depth + 1);
  }
}

async function literal(root: string, input: string): Promise<string> {
  let path = root;
  for (const part of input.split("/")) {
    path = join(path, part);
    const stat = await lstat(path, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error(`Symlink in selection: ${path}`);
    if (!stat?.isDirectory()) throw new Error(`No plugin directory matches: ${input}`);
  }
  if (!(await lstat(join(path, "package.json"), { throwIfNoEntry: false }))) throw new Error(`No package.json matches: ${input}`);
  return path;
}

export async function select(rootInput: string, inputs: string[]): Promise<string[]> {
  const root = resolve(rootInput);
  if ((await realpath(root)) !== root || !(await lstat(root)).isDirectory()) throw new Error("Root must be a real directory with no symlink components");
  const budget = { remaining: 4096 };
  const dirs = new Set<string>();
  for (const input of inputs) {
    const pattern = patternFor(input);
    const matches = new Set<string>();
    if (/[*?]/.test(input)) await scan({ pattern, budget, matches }, root, [0], 0);
    else matches.add(await literal(root, input));
    if (matches.size === 0) throw new Error(`No plugin directory matches: ${input}`);
    for (const dir of matches) dirs.add(dir);
    if (dirs.size > 12) throw new Error("Plugin count exceeds limit");
  }
  return [...dirs].sort();
}
