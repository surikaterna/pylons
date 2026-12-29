import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { build } from "./build.ts";
import type { Workspace } from "./host.ts";

export const a = await readFile(new URL("./customer.ts", import.meta.url), "utf8");
export const b = a
  .replace('version = "A"', 'version = "B"')
  .replace("request.name.trim()", '["B", request.id, request.expectedRevision, request.name.trim()].join("/")');
export const second = { id: "one", name: " Bea ", expectedRevision: 1 };

export async function install(host: Workspace, original: string, source: string) {
  await writeFile(original, source);
  return publish(host, original, await readFile(original, "utf8"));
}

export async function publish(host: Workspace, original: string, source: string) {
  const artifact = await build(original, host.trace, source);
  const output = await readFile(new URL(artifact.locator), "utf8");
  const encoded = output.split("sourceMappingURL=data:application/json;base64,")[1];
  assert.ok(encoded);
  const map: unknown = JSON.parse(Buffer.from(encoded, "base64").toString());
  assert.ok(map && typeof map === "object" && "sources" in map && "sourcesContent" in map);
  assert.deepEqual(map.sources, [pathToFileURL(original).href]);
  assert.deepEqual(map.sourcesContent, [source]);
  await host.install(artifact);
  return { url: artifact.locator, output };
}
