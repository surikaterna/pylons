import { snapshotJson } from "@pylons/contracts";
import type { LoaderOptions } from "./types.js";

export function reject(): never {
  throw new Error("invalid-loader-input");
}

export function field(input: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(input, key);
  if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) reject();
  return descriptor.value;
}

export function fields<K extends string>(input: unknown, keys: readonly K[]): (key: K) => unknown {
  if (typeof input !== "object" || input === null) reject();
  const prototype: unknown = Object.getPrototypeOf(input);
  if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(input).length !== keys.length) reject();
  return (key) => field(input, key);
}

export function list(input: unknown, maximum: number): readonly unknown[] {
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype) reject();
  const length: number = input.length;
  if (!Number.isSafeInteger(length) || length < 0 || length > maximum || Reflect.ownKeys(input).length !== length + 1) reject();
  return Array.from({ length }, (_, index) => field(input, String(index)));
}

export function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function origin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value;
}

export function allowlist(input: unknown, valid: (entry: unknown) => entry is string): readonly string[] {
  const entries = snapshotJson(input);
  if (!Array.isArray(entries) || !entries.every(valid)) reject();
  return entries;
}

function positive(value: unknown, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0 || value > maximum) reject();
  return value;
}

export function limits(input: unknown): LoaderOptions["limits"] {
  const read = fields(input, ["timeoutMilliseconds", "maximumBytes", "maximumMappings", "maximumMetadataCharacters", "maximumReservations"]);
  return Object.freeze({
    timeoutMilliseconds: positive(read("timeoutMilliseconds"), 2147483647),
    maximumBytes: positive(read("maximumBytes")),
    maximumMappings: positive(read("maximumMappings")),
    maximumMetadataCharacters: positive(read("maximumMetadataCharacters")),
    maximumReservations: positive(read("maximumReservations")),
  });
}
