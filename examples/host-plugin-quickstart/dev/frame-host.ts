import type { ArtifactLoader, Cancellation } from "@pylons/contracts";
import { createVersionOwnership } from "@pylons/core";
import { createLocalDebugRuntime, type LocalFramePlan } from "@pylons/core/local-debug";
import { localClock, localContext, localSession, matchesContext } from "../fixture-context.js";
import { parseCatalog } from "../local-plan.js";
import { browserTarget } from "../mf-release.js";
import { sameDefinition, titleAction, titlePoint } from "../title-contract.js";
import { matchesBinding, type Prepare } from "./bridge.js";

type Frame = Pick<Prepare, "packages" | "approvals" | "binding">;

function snapshot({ packages, approvals, binding }: Frame): LocalFramePlan {
  return {
    revision: binding.artifactVersion,
    plugins: parseCatalog(packages).map((definition) => ({
      definition,
      bindings: approvals.find((entry) => sameDefinition(entry.definition, definition.identity))?.bindings ?? [],
      values: {},
    })),
  };
}

export function frameHost(data: Frame, lifetime: Cancellation, loader: ArtifactLoader, didFailLoad: () => void) {
  const { approvals, binding } = data;
  const session = localSession(() => "local-editor");
  const plan = snapshot(data);
  const runtime = createLocalDebugRuntime({
    context: localContext,
    ...browserTarget,
    plan,
    lifetime,
    policy: {
      async evaluate(request) {
        if (request.lifetime.cancelled || !matchesContext(request.context, localContext) || request.host !== "browser") {
          return { kind: "deny", code: "unauthorized" };
        }
        const approval = approvals.find((entry) => sameDefinition(entry.definition, request.definition.identity));
        const selected = request.binding;
        const allowed = approval && (selected ? approval.bindings.some((entry) => matchesBinding(selected, entry)) : !approval.bindings.length);
        return allowed ? { kind: "allow" } : { kind: "deny", code: "untrusted" };
      },
    },
    supportedContributionKinds: [titlePoint.kind, titleAction.kind],
    clock: localClock,
    bounds: { policy: 2000, load: 4000, activation: 2000, replacement: 2000, cleanup: 2000 },
    securityStartupCapabilities: [],
    hostCapabilities: [],
    versionOwnership: createVersionOwnership(),
    observer: { observe() {} },
    diagnostics: { write: ({ code }) => code === "load-failed" && didFailLoad() },
    authority: session.authority,
    loader,
  });
  const plugin = plan.plugins.find((entry) => entry.bindings.some((selected) => matchesBinding(selected, binding)));
  const activation = plugin?.definition.extensions.find(({ id }) => id === binding.extensionId)?.activation;
  return { runtime, session, provider: activation?.kind === "demand-capability" ? activation.capability : undefined };
}
