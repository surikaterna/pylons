import type { AdmissionPolicy, ArtifactLoader, DiagnosticSink, Installation, PluginDefinition, ResolvedPlan, RuntimeSnapshot } from "@pylons/contracts";
import { createRuntime, createVersionOwnership, type InvocationAuthority } from "@pylons/core";
import type { Finding } from "./diagnostics.js";
import { localClock, localContext } from "./fixture-context.js";
import { localPlan, localPolicy, localSource, parseCatalog } from "./local-plan.js";
import { browserTarget } from "./mf-release.js";
import type { Approval } from "./operator-catalog.js";
import { discoverTitleActions } from "./title-actions.js";
import { sameDefinition, titleAction, titlePoint } from "./title-contract.js";

const kinds: readonly string[] = [titlePoint.kind, titleAction.kind];
const bounds = { source: 2000, policy: 2000, load: 4000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 };

function rejectedSelections(snapshots: readonly RuntimeSnapshot[], definitions: readonly PluginDefinition[], report: (finding: Finding) => void) {
  for (const { state, generation } of snapshots) {
    const { pluginId } = generation.definition;
    if (state === "denied") report({ code: "unapproved", pluginId });
    if (state !== "unsupported") continue;
    const definition = definitions.find(({ identity }) => sameDefinition(identity, generation.definition));
    const kind = definition?.contributions.find((entry) => entry.required && !kinds.includes(entry.kind));
    if (kind) report({ code: "unsupported-required-kind", pluginId, contributionId: kind.id });
    else report({ code: "incompatible-selection", pluginId });
  }
}

interface HostPorts {
  readonly authority: InvocationAuthority;
  loader(diagnostics: DiagnosticSink): ArtifactLoader;
  didFind?(finding: Finding): void;
}

export function createTitleHost(ports: HostPorts) {
  const report = (finding: Finding) => ports.didFind?.(finding);
  const diagnostics: DiagnosticSink = { write: ({ code }) => report({ code }) };
  const loader = ports.loader(diagnostics);
  let candidate: ResolvedPlan | undefined;
  // Core passes each generation's immutable Installation, not a mutable "latest approvals" view.
  const policies = new WeakMap<Installation, AdmissionPolicy>();
  let loadAttempts = 0;
  const runtime = createRuntime({
    context: localContext,
    ...browserTarget,
    source: localSource(() => candidate, localContext),
    policy: {
      async evaluate(request) {
        return (await policies.get(request.selection)?.evaluate(request)) ?? { kind: "deny", code: "untrusted" };
      },
    },
    supportedContributionKinds: kinds,
    clock: localClock,
    bounds,
    securityStartupCapabilities: [],
    hostCapabilities: [],
    versionOwnership: createVersionOwnership(),
    observer: { observe() {} },
    diagnostics,
    authority: ports.authority,
    loader: {
      load(request) {
        loadAttempts++;
        return loader.load(request);
      },
    },
  });
  async function apply(plan: ResolvedPlan, approvals: readonly Approval[]) {
    const policy = localPolicy(structuredClone(approvals), localContext);
    for (const installation of plan.inventory.installations) policies.set(installation, policy);
    candidate = plan;
    try {
      const refresh = await runtime.refresh();
      if (!refresh.success) throw new Error(`Pylons refresh failed: ${refresh.error.code}`);
      const snapshots = runtime.snapshots();
      rejectedSelections(snapshots, plan.definitions, report);
      return discoverTitleActions(runtime.metadata(), snapshots, plan, report);
    } finally {
      if (candidate === plan) candidate = undefined;
    }
  }
  return { runtime, apply, loadAttempts: () => loadAttempts };
}

// The opt-in dev menu uses a one-shot metadata projection, not the ordinary page's catalog transport.
export async function openTitleHost(packageDocuments: readonly unknown[], approvals: readonly Approval[], ports: HostPorts) {
  const plan = localPlan(parseCatalog(packageDocuments), approvals, localContext, crypto.randomUUID());
  const findings: Finding[] = [];
  const host = createTitleHost({
    ...ports,
    didFind: (finding) => {
      findings.push(finding);
      ports.didFind?.(finding);
    },
  });
  try {
    return { ...host, actions: await host.apply(plan, approvals), findings };
  } catch (error) {
    await host.runtime.shutdown();
    throw error;
  }
}
