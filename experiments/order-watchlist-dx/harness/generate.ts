import { z } from "zod/v3";

const shapeName = z.string().regex(/^[A-Z][A-Za-z0-9]*$/);
const reference = z.union([z.literal("boolean"), shapeName]);
const field = z.union([reference, z.object({ array: reference }).strict()]);
const shape = z.union([z.object({ pattern: z.string() }).strict(), z.object({ fields: z.record(z.string().regex(/^[a-z][A-Za-z0-9]*$/), field) }).strict()]);
const operation = z.record(z.string().regex(/^[a-z][A-Za-z0-9.]*$/), shapeName);
const slug = z.string().regex(/^[a-z][a-z0-9-]*$/);
const packageName = z
  .string()
  .max(214)
  .regex(/^[a-z0-9][a-z0-9._-]*$/)
  .refine((name) => name !== "node_modules" && name !== "favicon.ico");
const numeric = "(?:0|[1-9][0-9]*)";
const prerelease = `(?:${numeric}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const build = "[0-9A-Za-z-]+";
const semver = new RegExp(`^${numeric}\\.${numeric}\\.${numeric}(?:-${prerelease}(?:\\.${prerelease})*)?(?:\\+${build}(?:\\.${build})*)?$`);
const declaration = z
  .object({
    types: z.record(shapeName, shape),
    state: z.object({ slot: slug, schemaVersion: z.number().int().positive(), shape: shapeName, initial: z.unknown() }).strict(),
    commands: operation,
    events: operation,
  })
  .strict();
const packageManifest = z.object({ name: packageName, version: z.string().max(128).regex(semver), pylons: declaration });

function resolve(name: string, known: ReadonlySet<string>) {
  if (name === "boolean") return "z.boolean()";
  if (!known.has(name)) throw new Error(`Unknown or forward-referenced shape: ${name}`);
  return `shape${name}`;
}

function emitShapes(types: z.infer<typeof declaration>["types"]) {
  const known = new Set<string>();
  const lines = Object.entries(types).map(([name, value]) => {
    const expression =
      "pattern" in value
        ? `z.string().regex(new RegExp(${JSON.stringify(value.pattern)}))`
        : `z.object({ ${Object.entries(value.fields)
            .map(([key, spec]) => `${JSON.stringify(key)}: ${typeof spec === "string" ? resolve(spec, known) : `z.array(${resolve(spec.array, known)})`}`)
            .join(", ")} }).strict()`;
    known.add(name);
    return `const shape${name} = ${expression};`;
  });
  return { lines, known };
}

function emitOperations(commands: Record<string, string>, events: Record<string, string>, known: ReadonlySet<string>) {
  if (Object.keys(commands).length === 0 || Object.keys(events).length === 0) throw new Error("Declare at least one command and event");
  const names = new Set<string>();
  const envelopes: string[] = [];
  for (const [kind, operations] of Object.entries({ command: commands, event: events })) {
    for (const [name, input] of Object.entries(operations)) {
      if (names.has(name)) throw new Error(`Duplicate operation: ${name}`);
      names.add(name);
      envelopes.push(`z.object({ kind: z.literal("${kind}"), name: z.literal("${name}"), input: ${resolve(input, known)} }).strict()`);
    }
  }
  return { names, envelopes };
}

function dispatchCase(name: string) {
  const member = name.includes(".") ? `["${name}"]` : `.${name}`;
  return `    case "${name}": return handlers${member}(draft, call.input);`;
}

export function generate(manifest: unknown) {
  const { name, version, pylons } = packageManifest.parse(manifest);
  const { types, state, commands, events } = pylons;
  if (state.initial === undefined) throw new Error("Declare the initial state");
  const { lines, known } = emitShapes(types);
  const { names, envelopes } = emitOperations(commands, events, known);
  const definition = { pluginId: name, definitionVersion: version };
  const stateMetadata = { slot: state.slot, schemaVersion: state.schemaVersion };
  return `// Generated from package.json; do not edit.
import type { Draft } from "immer";
import { z } from "zod/v3";

${lines.join("\n")}

export const definitionIdentity = Object.freeze(${JSON.stringify(definition)});
export const stateMetadata = Object.freeze(${JSON.stringify(stateMetadata)});
export const stateSchema = ${resolve(state.shape, known)};
export const initialState = stateSchema.parse(${JSON.stringify(state.initial)});
export type State = z.infer<typeof stateSchema>;

export const callSchema = z.discriminatedUnion("name", [${envelopes.join(",\n")}]);
export type Call = z.infer<typeof callSchema>;
type Input<Name extends Call["name"]> = Extract<Call, { name: Name }>["input"];
export type Handlers = { [Name in Call["name"]]: (draft: Draft<State>, input: Input<Name>) => undefined };

type Args<Entry extends Call> = Entry extends Call ? [name: Entry["name"], input: Entry["input"]] : never;

export const receiptSchema = z.object({
  schemaVersion: z.literal(stateMetadata.schemaVersion),
  state: stateSchema,
  revision: z.number().int().nonnegative(),
  changed: z.boolean(),
}).strict();
export type Receipt = z.infer<typeof receiptSchema>;
export type CallCommand = (...args: Args<Extract<Call, { kind: "command" }>>) => Promise<Receipt>;
export type DeliverEvent = (...args: Args<Extract<Call, { kind: "event" }>>) => Promise<Receipt>;

export function dispatch(draft: Draft<State>, call: Call, handlers: Handlers): undefined {
  switch (call.name) {
${[...names].map(dispatchCase).join("\n")}
  }
}
`;
}

if (import.meta.main) {
  const manifest: unknown = await Bun.file("package.json").json();
  await Bun.write("watchlist.generated.ts", generate(manifest));
}
