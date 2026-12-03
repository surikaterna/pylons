import { strict as assert } from "node:assert";
import { SourceMap } from "node:module";
import type { ActivationContext, Capability, PluginDefinition, Provider } from "@pylons/contracts";
import { object } from "../src/plugins.js";

export async function assertFactory(source: string, definition: PluginDefinition, capability: Capability, output: string) {
  const module: unknown = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
  assert(object(module) && object(module.factory) && typeof module.factory.activate === "function", "named object-ABI factory");
  const providers: Provider[] = [];
  const cancellation = { cancelled: false, onCancel: () => ({ dispose() {} }) };
  const scope = { tenantId: "test", hostId: "producer-only" };
  const active: unknown = await module.factory.activate({
    generation: { scope, definition: definition.identity, generationId: "test", desiredRevision: "test" },
    host: "browser",
    configuration: { schemaVersion: 1, definition: definition.identity, scope, revision: "test", values: {} },
    cancellation,
    providers: {
      register(provided, provider) {
        assert.deepEqual(provided, capability);
        providers.push(provider);
        return { success: true, data: { dispose() {} } };
      },
    },
    resources: { own() {} },
  } satisfies ActivationContext);
  assert(object(active) && active.success === true && providers.length === 1);
  const [provider] = providers;
  assert(provider);
  const result = await provider.invoke("hello WORLD", {
    principal: { subjectId: "test" },
    credential: { reference: "test" },
    transaction: { id: "test" },
    cancellation,
  });
  assert.deepEqual(result, { success: true, data: output });
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

function sourceMap(source: string) {
  const encoded = /sourceMappingURL=data:application\/json[^,]*,([A-Za-z0-9+/=]+)\s*$/.exec(source)?.[1];
  assert(encoded, "inline map");
  const parsed: unknown = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  assert(object(parsed) && parsed.version === 3 && strings(parsed.sources) && strings(parsed.sourcesContent) && strings(parsed.names));
  assert(typeof parsed.mappings === "string" && parsed.mappings.length);
  return new SourceMap({
    file: "factory.js",
    sourceRoot: "",
    version: parsed.version,
    sources: parsed.sources,
    sourcesContent: parsed.sourcesContent,
    names: parsed.names,
    mappings: parsed.mappings,
  });
}

export function assertMapped(source: string, path: string, original: string, marker: string) {
  const map = sourceMap(source);
  assert.equal(map.payload.sourcesContent[map.payload.sources.indexOf(path)], original);
  const generated = source.split("\n");
  const line = generated.findIndex((text) => text.includes(marker));
  assert(line >= 0);
  const entry = map.findEntry(line, generated[line]?.indexOf(marker) ?? -1);
  assert("originalSource" in entry);
  assert.equal(entry.originalSource, path);
  assert.equal(
    entry.originalLine,
    original.split("\n").findIndex((text) => text.includes(marker)),
  );
  return { path, generatedLine: line + 1, originalLine: entry.originalLine + 1 };
}
