function canonicalJson(value: unknown): string {
  // Keep the JSON grammar and escaping, but emit signed zero as its own numeric token.
  if (typeof value === "number" && Number.isFinite(value)) return Object.is(value, -0) ? "-0" : JSON.stringify(value);
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value !== "object") throw new Error("invalid-selector-value");
  const entries: [string, unknown][] = Object.entries(value);
  entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`).join(",")}}`;
}

// Only frozen snapshots and checked construction values enter the key.
export function selector(host: string, definition: unknown, extension: unknown, binding: unknown): string {
  return canonicalJson([host, definition, extension, binding]);
}
