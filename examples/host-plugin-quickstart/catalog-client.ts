import { fields } from "./catalog-fields.js";
import { catalogBytes, catalogReadTimeout, grantIsCurrent } from "./grant.js";
import { catalogPath, composeCatalog } from "./operator-catalog.js";

async function readCatalogBody(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing title catalog response");
  const bytes = new Uint8Array(catalogBytes);
  let total = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (total + value.length > bytes.length) throw new Error("Title catalog exceeds its byte limit");
      bytes.set(value, total);
      total += value.length;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, total)));
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readGrant(origin: string, lifetime: AbortSignal) {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(catalogReadTimeout)]);
  const started = Date.now();
  const url = new URL(catalogPath, origin);
  const response = await fetch(url, { signal, redirect: "error", cache: "no-store", mode: "same-origin" });
  if (!response.ok) throw new Error("Could not read the installed title catalog");
  const { expiresAt, packages, operator } = fields(await readCatalogBody(response, signal), ["expiresAt", "packages", "operator"]);
  const catalog = await composeCatalog(origin, { packages, operator });
  return {
    ...catalog,
    accept() {
      // Judge both limits at one observed wall-clock instant, not at Core completion.
      const now = Date.now();
      signal.throwIfAborted();
      if (now >= started + catalogReadTimeout || !grantIsCurrent(expiresAt, now)) throw new Error("The title catalog grant is no longer current");
    },
  };
}
