import assert from "node:assert/strict";
import type { ScopedGeneration } from "@pylons/contracts";
import { z } from "zod/v3";
import { generate } from "./generate.ts";
import { stateOwnerKey } from "./owner.ts";

const nextRelease = "0.2.0-rc.1+build.7";

export async function checkManifest() {
  const raw: unknown = await Bun.file("package.json").json();
  const manifest = z
    .object({ name: z.string(), version: z.string(), pylons: z.object({ state: z.object({ slot: z.string() }).passthrough() }).passthrough() })
    .parse(raw);
  const rejects = (candidate: unknown, key: string) =>
    assert.throws(
      () => generate(candidate),
      (error) => error instanceof z.ZodError && error.issues.some((issue) => issue.path[0] === key),
    );
  rejects({ pylons: manifest.pylons, version: manifest.version }, "name");
  rejects({ pylons: manifest.pylons, name: manifest.name }, "version");
  for (const name of ["@scope/watchlist", "Watchlist", "node_modules", "watchlist\n"]) {
    rejects({ ...manifest, name }, "name");
  }
  for (const version of ["", "slice-1", "1.2", "^1.2.3", "v1.2.3", "01.2.3", "1.2.3-00", "1.2.3\n"]) {
    rejects({ ...manifest, version }, "version");
  }
  rejects({ ...manifest, pylons: { ...manifest.pylons, pluginId: manifest.name } }, "pylons");
  assert.doesNotThrow(() => generate({ ...manifest, version: nextRelease }));
  console.log("manifest identity validation passed (npm name + exact SemVer only)");
  return { definition: { pluginId: manifest.name, definitionVersion: manifest.version }, slot: manifest.pylons.state.slot };
}

export function checkOwnerKey(generation: ScopedGeneration, slot: string) {
  const sessionId = "owner-key-proof";
  const { definition, scope } = generation;
  const key = stateOwnerKey(generation, sessionId);
  assert.equal(key, JSON.stringify([definition.pluginId, slot, scope.hostId, scope.tenantId, sessionId]));
  const otherRelease = definition.definitionVersion === nextRelease ? "0.3.0" : nextRelease;
  const other = { ...generation, definition: { ...definition, definitionVersion: otherRelease } };
  assert.equal(stateOwnerKey(other, sessionId), key);
  console.log("owner key unchanged for a different definition release (key comparison, not reload)");
}
