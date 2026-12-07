import type { JsonValue } from "./json.js";

export class SnapshotFailure extends Error {
  override readonly name = "SnapshotFailure";
}

interface Budget {
  remaining: number;
  characters: number;
  readonly active: Set<object>;
}

function fail(): never {
  throw new SnapshotFailure();
}

function primitive(value: unknown, budget: Budget): JsonValue | undefined {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : fail();
  if (typeof value !== "string") return undefined;
  budget.characters -= value.length;
  if (budget.characters < 0) fail();
  return value;
}

function sample(value: object, keys: readonly PropertyKey[]): unknown[] {
  const values: unknown[] = [];
  for (const key of keys) {
    if (typeof key !== "string") fail();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) fail();
    if (Array.isArray(value) && key === "length") continue;
    if (!descriptor.enumerable) fail();
    values.push(descriptor.value);
  }
  return values;
}

function arraySnapshot(value: readonly unknown[], keys: readonly PropertyKey[], values: readonly unknown[], budget: Budget, depth: number): JsonValue {
  if (values.length !== value.length) fail();
  const output: JsonValue[] = [];
  let index = 0;
  for (const key of keys) {
    if (key === "length") continue;
    if (key !== String(index)) fail();
    output.push(clone(values[index++], budget, depth + 1));
  }
  return Object.freeze(output);
}

function objectSnapshot(keys: readonly PropertyKey[], values: readonly unknown[], budget: Budget, depth: number): JsonValue {
  const output: { [key: string]: JsonValue } = {};
  let index = 0;
  for (const key of keys) {
    if (typeof key !== "string") fail();
    budget.characters -= key.length;
    if (budget.characters < 0) fail();
    Object.defineProperty(output, key, { value: clone(values[index++], budget, depth + 1), enumerable: true });
  }
  return Object.freeze(output);
}

function clone(value: unknown, budget: Budget, depth: number): JsonValue {
  if (--budget.remaining < 0 || depth > 64) fail();
  const scalar = primitive(value, budget);
  if (scalar !== undefined) return scalar;
  if (typeof value !== "object" || value === null || budget.active.has(value)) fail();
  const prototype: unknown = Object.getPrototypeOf(value);
  if (Array.isArray(value) ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) fail();
  budget.active.add(value);
  try {
    const keys = Reflect.ownKeys(value);
    if (keys.length > budget.remaining + 1) fail();
    // Sample all siblings before a descendant can re-enter and change them.
    const values = sample(value, keys);
    return Array.isArray(value) ? arraySnapshot(value, keys, values, budget, depth) : objectSnapshot(keys, values, budget, depth);
  } finally {
    budget.active.delete(value);
  }
}

/** Detach and deeply freeze plain JSON data. Throws for invalid data or beyond the fixed depth, node or character budgets. */
export function snapshotJson(value: unknown): JsonValue {
  return clone(value, { remaining: 10_000, characters: 1_000_000, active: new Set() }, 0);
}
