import type { ArtifactBinding, ArtifactLoader, DiagnosticSink, ResolvedPlan } from "@pylons/contracts";
import { type ArtifactMapping, createBrowserLoader } from "@pylons/loader-mf/browser";
import { readGrant } from "./catalog-client.js";
import { localContext, type localSession } from "./fixture-context.js";
import { createTitleHost } from "./host.js";
import { localPlan, sameBinding } from "./local-plan.js";
import { localLoaderOptions } from "./mf-release.js";
import { catalogDigest, definitionDigest } from "./operator-catalog.js";
import { type PresentedAction, sameMapping } from "./title-actions.js";
import { sameDefinition } from "./title-contract.js";

interface Release {
  readonly mapping: ArtifactMapping;
  readonly definitionSha256: string;
  readonly loader: ArtifactLoader;
}

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sameJson(left: unknown, right: unknown, exactNumbers: boolean): boolean {
  if (Object.is(left, right) || (!exactNumbers && left === right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item: unknown, index) => sameJson(item, right[index], exactNumbers));
  }
  if (!record(left) || !record(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key], exactNumbers));
}

export function classifyRelease(prior: ArtifactMapping, next: ArtifactMapping): "distinct" | "unchanged" | "incompatible" {
  if (!sameBinding(prior.binding, next.binding) || !sameJson(prior.definition, next.definition, false)) return "distinct";
  // Core folds signed zero in JSON; MF's exact lookup doesn't. Even that change cannot share a live instance.
  return sameMapping(prior, next) && sameJson(prior.definition, next.definition, true) ? "unchanged" : "incompatible";
}

function reusableRelease(retained: readonly Release[], mapping: ArtifactMapping, note: (text: string) => void): Release | undefined {
  for (const prior of retained) {
    const compatibility = classifyRelease(prior.mapping, mapping);
    if (compatibility === "unchanged") return prior;
    if (compatibility === "incompatible") {
      note("Refresh · incompatible-mf-mapping");
      throw new Error("Changed MF mapping needs a distinct executable binding");
    }
  }
}

function releaseLoader(origin: string, sink: DiagnosticSink, note: (text: string) => void, mapping: ArtifactMapping): ArtifactLoader {
  const loader = createBrowserLoader(localLoaderOptions(origin, [mapping], [mapping.publisherId], sink));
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
}

function snapshotBindings(plan: ResolvedPlan, releases: readonly Release[], bindings: WeakMap<ArtifactBinding, Release>) {
  for (const installation of plan.inventory.installations) {
    for (const binding of installation.operatorBindings) {
      const release = releases.find(
        ({ mapping }) => sameDefinition(installation.definition, mapping.definition.identity) && sameBinding(binding, mapping.binding),
      );
      if (!release) throw new Error("Missing MF mapping for an approved binding");
      bindings.set(binding, release);
    }
  }
}

export function createEditorHost(origin: string, session: ReturnType<typeof localSession>, note: (text: string) => void) {
  // An in-flight load can only resolve a binding from its own plan. Unused snapshots can be collected.
  const bindings = new WeakMap<ArtifactBinding, Release>();
  let retained: readonly Release[] = [];
  let diagnostics: DiagnosticSink | undefined;
  const host = createTitleHost({
    authority: session.authority,
    didFind: ({ code, pluginId, contributionId }) => note([code, pluginId, contributionId].filter(Boolean).join(" · ")),
    loader(sink) {
      diagnostics = sink;
      return {
        async load(request) {
          const release = bindings.get(request.binding);
          return release ? release.loader.load(request) : { success: false, error: { code: "denied" } };
        },
      };
    },
  });

  async function prepareRelease(mapping: ArtifactMapping): Promise<Release> {
    const reusable = reusableRelease(retained, mapping, note);
    const definitionSha256 = await definitionDigest(mapping.definition);
    if (!diagnostics) throw new Error("Missing title loader diagnostics");
    // Author approval retains the new ordered digest. Loader options are host constants plus this origin and mapping's publisher.
    return { mapping, definitionSha256, loader: reusable?.loader ?? releaseLoader(origin, diagnostics, note, mapping) };
  }

  async function refresh(signal: AbortSignal) {
    const grant = await readGrant(origin, signal);
    const { definitions, approvals, mappings, publishers } = grant;
    // A revision identifies these contents; it is not ordered, timed, or renewed with the grant.
    const revision = await catalogDigest({ definitions, approvals, mappings, publishers });
    const plan = localPlan(definitions, approvals, localContext, revision);
    const releases = await Promise.all(mappings.map(prepareRelease));
    snapshotBindings(plan, releases, bindings);
    grant.accept();
    const selected = await host.apply(plan, approvals);
    signal.throwIfAborted();
    retained = releases;
    return selected.flatMap(({ binding, ...action }): PresentedAction[] => {
      const release = bindings.get(binding);
      return release ? [{ ...action, mapping: release.mapping, definitionSha256: release.definitionSha256 }] : [];
    });
  }
  return { ...host, refresh };
}
