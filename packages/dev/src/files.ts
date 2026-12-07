import { constants, type Dirent } from "node:fs";
import { lstat, open, opendir } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";

export const depthLimit = 12;

const generated = new Set(["build", "coverage", "dist", "node_modules", "out", "worktrees"]);

export function pruned(name: string): boolean {
  return name.startsWith(".") || generated.has(name);
}

export function isInside(parent: string, path: string): boolean {
  const suffix = relative(parent, path);
  return suffix !== "" && suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

export async function entries(path: string, budget: { remaining: number }): Promise<Dirent[]> {
  const names: Dirent[] = [];
  for await (const entry of await opendir(path)) {
    if (--budget.remaining < 0) throw new Error("Directory entries exceed enumeration limit");
    if (!pruned(entry.name)) names.push(entry);
  }
  return names.sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
}

export async function readBounded(path: string, limit: number): Promise<Buffer> {
  if (!(await lstat(path)).isFile()) throw new Error(`Not a regular file: ${path}`);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error(`Invalid file or file exceeds byte limit: ${path}`);
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > stat.size) throw new Error(`File changed while reading: ${path}`);
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}
