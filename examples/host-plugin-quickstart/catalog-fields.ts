export function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`Expected object with ${keys.join(", ")}`);
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    throw new Error(`Expected exactly fields: ${keys.join(", ")}`);
  }
  return Object.fromEntries(Object.entries(value));
}

export function text(value: unknown, field: string, pattern = /^.{1,128}$/): string {
  if (typeof value !== "string" || !pattern.test(value) || /[\r\n]/.test(value)) throw new Error(`Invalid catalog field: ${field}`);
  return value;
}

export function rows(value: unknown, field: string, maximum = 16): readonly unknown[] {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`Invalid catalog list: ${field}`);
  return value;
}

export function unique(values: readonly string[], field: string): void {
  if (new Set(values).size !== values.length) throw new Error(`Duplicate ${field}`);
}
