import assert from "node:assert/strict";
import { cwd } from "node:process";

// Check the actual plugin ABI at runtime without importing Vite's conflicting vendor declarations.
export function field(value: unknown, key: string): unknown {
  assert(value && typeof value === "object" && Object.hasOwn(value, key), key);
  return Reflect.get(value, key);
}

export async function load(name: string): Promise<unknown> {
  assert(import.meta.resolve(name).startsWith(`file://${cwd()}/node_modules/`), name);
  return import(name);
}
