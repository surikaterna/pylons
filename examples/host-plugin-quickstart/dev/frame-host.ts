import type { ArtifactLoader } from "@pylons/contracts";
import { createRuntime, createVersionOwnership } from "@pylons/core";
import { localClock, localContext, localSession } from "../fixture-context.js";
import { localPlan, localPolicy, localSource, parseCatalog } from "../local-plan.js";
import { browserTarget } from "../mf-release.js";
import { discoverTitleActions } from "../title-actions.js";
import { sameDefinition, titleAction, titlePoint } from "../title-contract.js";
import type { Prepare } from "./bridge.js";
import { inspectionBudget } from "./debug-session.js";

type Frame = Pick<Prepare, "packages" | "approvals" | "binding" | "expiresAt">;

// Keep the normal packed host's one-minute plan and ordinary invocation budget intact.
export function frameHost(data: Frame, loader: ArtifactLoader, didFailLoad: () => void) {
  const { packages, approvals, expiresAt, binding } = data;
  const session = localSession(() => "local-editor");
  const base = localPlan(parseCatalog(packages), approvals, localContext, Date.now());
  const plan = { ...base, inventory: { ...base.inventory, validity: { freshUntil: expiresAt, authorizedUntil: expiresAt } } };
  const runtime = createRuntime({
    context: localContext,
    ...browserTarget,
    source: localSource(plan, localContext),
    policy: localPolicy(approvals, localContext),
    supportedContributionKinds: [titlePoint.kind, titleAction.kind],
    clock: localClock,
    bounds: { source: 2000, policy: 2000, load: 4000, activation: 2000, invocation: inspectionBudget, replacement: 2000, cleanup: 2000 },
    securityStartupCapabilities: [],
    hostCapabilities: [],
    versionOwnership: createVersionOwnership(),
    observer: { observe() {} },
    diagnostics: { write: ({ code }) => code === "load-failed" && didFailLoad() },
    authority: session.authority,
    loader,
  });
  return {
    runtime,
    session,
    provider() {
      const approval = approvals.find(({ bindings }) => bindings.some(({ locator }) => locator === binding.locator));
      const actions = discoverTitleActions(runtime.metadata(), runtime.snapshots(), plan, () => {});
      return approval && actions.find(({ definition }) => sameDefinition(definition, approval.definition))?.provider;
    },
  };
}
