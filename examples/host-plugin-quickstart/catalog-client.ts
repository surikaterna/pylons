import { type ArtifactMapping, createBrowserLoader } from "@pylons/loader-mf/browser";
import { fields } from "./catalog-fields.js";
import type { localSession } from "./fixture-context.js";
import { catalogBytes, catalogReadTimeout, grantIsCurrent } from "./grant.js";
import { openTitleHost } from "./host.js";
import { sameBinding } from "./local-plan.js";
import { localLoaderOptions } from "./mf-release.js";
import { catalogPath, composeCatalog, definitionDigest } from "./operator-catalog.js";
import type { PresentedAction, SelectedTitleAction } from "./title-actions.js";
import { sameDefinition } from "./title-contract.js";

type VersionOwner = NonNullable<Parameters<typeof openTitleHost>[2]["versionOwnership"]>;

async function readCatalogBody(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing title catalog response");
  const bytes = new Uint8Array(catalogBytes);
  let total = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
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

async function readGrant(origin: string, lifetime: AbortSignal) {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(catalogReadTimeout)]);
  const started = Date.now();
  const url = new URL(catalogPath, origin);
  const response = await fetch(url, { signal, redirect: "error", cache: "no-store", mode: "same-origin" });
  if (!response.ok) throw new Error("Could not read the installed title catalog");
  const { expiresAt, packages, operator } = fields(await readCatalogBody(response, signal), ["expiresAt", "packages", "operator"]);
  const catalog = await composeCatalog(origin, { packages, operator });
  signal.throwIfAborted();
  if (Date.now() >= started + catalogReadTimeout || !grantIsCurrent(expiresAt)) throw new Error("The title catalog grant is no longer current");
  return { ...catalog, expiresAt };
}

async function presentActions(actions: readonly SelectedTitleAction[], mappings: readonly ArtifactMapping[]) {
  const presented: PresentedAction[] = [];
  for (const { binding, ...action } of actions) {
    const mapping = mappings.find((entry) => sameDefinition(entry.definition.identity, action.definition) && sameBinding(entry.binding, binding));
    if (!mapping) throw new Error("Missing MF mapping for the admitted title action");
    presented.push({ ...action, mapping, definitionSha256: await definitionDigest(mapping.definition) });
  }
  return presented;
}

export async function connectTitleHost(
  session: ReturnType<typeof localSession>,
  versionOwnership: VersionOwner,
  signal: AbortSignal,
  note: (text: string) => void,
) {
  const origin = location.origin;
  const { packages, approvals, mappings, publishers, expiresAt } = await readGrant(origin, signal);
  const host = await openTitleHost(packages, approvals, {
    authority: session.authority,
    expiresAt,
    versionOwnership,
    didFind: ({ code, pluginId, contributionId }) => note([code, pluginId, contributionId].filter(Boolean).join(" · ")),
    loader(_definitions, sink) {
      const loader = createBrowserLoader(localLoaderOptions(origin, mappings, publishers, sink));
      return {
        async load(request) {
          const {
            definition: { identity },
            binding,
          } = request;
          const target = `${identity.pluginId}@${identity.definitionVersion} · ${binding.extensionId}/${binding.artifactKey}`;
          note(`Load · ${target} · ${binding.locator} · sha256:${binding.integrity.digest}`);
          const outcome = await loader.load(request);
          if (!outcome.success) note(`Load · ${outcome.error.code} · ${target}`);
          return outcome;
        },
      };
    },
  });
  try {
    return { ...host, expiresAt, actions: await presentActions(host.actions, mappings) };
  } catch (error) {
    await host.runtime.shutdown();
    throw error;
  }
}
