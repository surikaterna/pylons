export type CustomerConfig = Readonly<{ nameLimit: number; nameStyle: "normal" | "initials" }>;

function reject(): never {
  throw Error("Invalid Customer configuration");
}

// Inspect data properties once; never spread the original patch into host state.
function fields(input: unknown, allowed: string[]) {
  if (!input || typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype) reject();
  const result = new Map<string, unknown>();
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== "string" || !allowed.includes(key)) reject();
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) reject();
    result.set(key, descriptor.value);
  }
  return result;
}

function pair(input: unknown): readonly [unknown, unknown] {
  if (!Array.isArray(input) || input.length !== 2 || Reflect.ownKeys(input).length !== 3) reject();
  return [Object.getOwnPropertyDescriptor(input, "0")?.value, Object.getOwnPropertyDescriptor(input, "1")?.value];
}

function positive(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) reject();
  return value;
}

export function customerValidator(schema: unknown) {
  const root = fields(schema, ["$schema", "type", "additionalProperties", "required", "properties"]);
  if (root.get("$schema") !== "http://json-schema.org/draft-07/schema#") reject();
  if (root.get("type") !== "object" || root.get("additionalProperties") !== false) reject();
  const [first, second] = pair(root.get("required"));
  if (first !== "nameLimit" || second !== "nameStyle") reject();
  const properties = fields(root.get("properties"), ["nameLimit", "nameStyle"]);
  const limit = fields(properties.get("nameLimit"), ["type", "minimum", "maximum"]);
  const style = fields(properties.get("nameStyle"), ["type", "enum"]);
  const min = positive(limit.get("minimum"));
  const max = positive(limit.get("maximum"));
  if (limit.get("type") !== "integer" || min > max || style.get("type") !== "string") reject();
  const [normal, initials] = pair(style.get("enum"));
  if (normal !== "normal" || initials !== "initials") reject();
  const styles: readonly CustomerConfig["nameStyle"][] = [normal, initials];

  function layer(input: unknown): Partial<CustomerConfig> {
    const values = fields(input, ["nameLimit", "nameStyle"]);
    const nameStyle = styles.find((candidate) => candidate === values.get("nameStyle"));
    if (values.has("nameStyle") && !nameStyle) reject();
    const patch = nameStyle ? { nameStyle } : {};
    if (!values.has("nameLimit")) return patch;
    const nameLimit = positive(values.get("nameLimit"));
    if (nameLimit < min || nameLimit > max) reject();
    return { ...patch, nameLimit };
  }

  function effective(input: unknown): CustomerConfig {
    const { nameLimit, nameStyle } = layer(input);
    if (nameLimit === undefined || nameStyle === undefined) reject();
    return Object.freeze({ nameLimit, nameStyle });
  }

  return { layer, effective };
}
