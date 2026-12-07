import type { ArtifactBinding, ArtifactLoader, DiagnosticSink, ResolvedPlan } from "@pylons/contracts";
import { type ArtifactMapping, createBrowserLoader } from "@pylons/loader-mf/browser";
import { readGrant } from "./catalog-client.js";
import { localContext } from "./fixture-context.js";
import { createTitleHost } from "./host.js";
import { localPlan, sameBinding } from "./local-plan.js";
import { localLoaderOptions } from "./mf-release.js";
import { catalogDigest, definitionDigest } from "./operator-catalog.js";
import { type PresentedAction, type SelectedTitleAction, sameMapping } from "./title-actions.js";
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

function present(selected: readonly SelectedTitleAction[], bindings: WeakMap<ArtifactBinding, Release>): PresentedAction[] {
  return selected.flatMap(({ binding, ...action }) => {
    const release = bindings.get(binding);
    return release ? [{ ...action, mapping: release.mapping, definitionSha256: release.definitionSha256 }] : [];
  });
}

class EditorCatalog {
  // An in-flight load can only resolve a binding from its own plan. Unused snapshots can be collected.
  private readonly bindings = new WeakMap<ArtifactBinding, Release>();
  private retained: readonly Release[] = [];
  private applying: ReturnType<ReturnType<typeof createTitleHost>["apply"]> | undefined;
  private latest: AbortController | undefined;
  private closed = false;
  private diagnostics: DiagnosticSink | undefined;
  readonly host: ReturnType<typeof createTitleHost>;

  constructor(
    private readonly origin: string,
    private readonly note: (text: string) => void,
  ) {
    const bindings = this.bindings;
    this.host = createTitleHost({
      didFind: ({ code, pluginId, contributionId }) => note([code, pluginId, contributionId].filter(Boolean).join(" · ")),
      loader: (sink) => {
        this.diagnostics = sink;
        return {
          async load(request) {
            const release = bindings.get(request.binding);
            return release ? release.loader.load(request) : { success: false, error: { code: "denied" } };
          },
        };
      },
    });
  }

  private prepareRelease(mapping: ArtifactMapping, definitionSha256: string): Release {
    const reusable = reusableRelease(this.retained, mapping, this.note);
    if (!this.diagnostics) throw new Error("Missing title loader diagnostics");
    // Author approval retains the new ordered digest. Loader options are host constants plus this origin and mapping's publisher.
    return { mapping, definitionSha256, loader: reusable?.loader ?? releaseLoader(this.origin, this.diagnostics, this.note, mapping) };
  }

  private issue(lifetime: AbortSignal) {
    lifetime.throwIfAborted();
    if (this.closed) throw new Error("Title editor host is closed");
    const previous = this.latest;
    const request = new AbortController();
    this.latest = request;
    const signal = AbortSignal.any([lifetime, request.signal]);
    const requireCurrent = () => {
      signal.throwIfAborted();
      if (this.latest !== request) throw new Error("Title catalog request is no longer current");
    };
    previous?.abort();
    requireCurrent();
    return { signal, requireCurrent };
  }

  async refresh(lifetime: AbortSignal) {
    const { signal, requireCurrent } = this.issue(lifetime);
    const grant = await readGrant(this.origin, signal);
    requireCurrent();
    const { definitions, approvals, mappings, publishers } = grant;
    // A revision identifies these contents; it is not ordered, timed, or renewed with the grant.
    const [revision, digests] = await Promise.all([
      catalogDigest({ definitions, approvals, mappings, publishers }),
      Promise.all(mappings.map(({ definition }) => definitionDigest(definition))),
    ]);
    // Only wait for an already-submitted apply, never for a superseded read.
    if (this.applying) await this.applying.catch(() => {});
    requireCurrent();
    const plan = localPlan(definitions, approvals, localContext, revision);
    const releases = mappings.map((mapping, index) => {
      const digest = digests[index];
      if (!digest) throw new Error("Missing approved definition digest");
      return this.prepareRelease(mapping, digest);
    });
    snapshotBindings(plan, releases, this.bindings);
    const applied = this.host.apply(plan, approvals, () => {
      grant.accept();
      // The clock may reenter the host. Check issuance after sampling, at Core entry.
      requireCurrent();
    });
    this.applying = applied;
    try {
      const selected = await applied;
      // These releases were admitted even if a newer read now owns menu publication.
      if (this.applying === applied) this.retained = releases;
      requireCurrent();
      return present(selected, this.bindings);
    } finally {
      if (this.applying === applied) this.applying = undefined;
    }
  }

  withdraw(close = false) {
    if (close) {
      this.closed = true;
      this.retained = [];
    }
    const previous = this.latest;
    this.latest = undefined;
    this.applying = undefined;
    // A revoke retires Core instances, not browser modules already evaluated by the loader.
    const { revoke, shutdown } = this.host.runtime;
    const cleanup = close ? shutdown() : revoke();
    previous?.abort();
    return cleanup;
  }
}

export function createEditorHost(origin: string, note: (text: string) => void) {
  const catalog = new EditorCatalog(origin, note);
  const { runtime, loadAttempts } = catalog.host;
  return {
    refresh: catalog.refresh.bind(catalog),
    loadAttempts,
    runtime: {
      demand: runtime.demand,
      invoke: runtime.invoke,
      onState: runtime.onState,
      snapshots: runtime.snapshots,
      revoke: () => catalog.withdraw(),
      shutdown: () => catalog.withdraw(true),
    },
  };
}
