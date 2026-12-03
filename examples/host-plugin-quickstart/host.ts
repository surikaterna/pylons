import type { ArtifactLoader, DiagnosticSink, PluginDefinition, RuntimeSnapshot } from "@pylons/contracts";
import { createRuntime, createVersionOwnership, type InvocationAuthority, type VersionOwnership } from "@pylons/core";
import type { Finding } from "./diagnostics.js";
import { localClock, localContext } from "./fixture-context.js";
import { grantIsCurrent } from "./grant.js";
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
  readonly expiresAt: number;
  readonly versionOwnership?: VersionOwnership;
  loader(definitions: readonly PluginDefinition[], diagnostics: DiagnosticSink): ArtifactLoader;
  didFind?(finding: Finding): void;
}

export async function openTitleHost(packageDocuments: readonly unknown[], approvals: readonly Approval[], ports: HostPorts) {
  const definitions = parseCatalog(packageDocuments);
  if (!grantIsCurrent(ports.expiresAt)) throw new Error("The title catalog grant is no longer current");
  const plan = localPlan(definitions, approvals, localContext, ports.expiresAt);
  const findings: Finding[] = [];
  const report = (finding: Finding) => {
    findings.push(finding);
    ports.didFind?.(finding);
  };
  const diagnostics: DiagnosticSink = { write: ({ code }) => report({ code }) };
  const loader = ports.loader(definitions, diagnostics);
  let loadAttempts = 0;
  const runtime = createRuntime({
    context: localContext,
    ...browserTarget,
    source: localSource(plan, localContext),
    policy: localPolicy(approvals, localContext),
    supportedContributionKinds: kinds,
    clock: localClock,
    bounds,
    securityStartupCapabilities: [],
    hostCapabilities: [],
    versionOwnership: ports.versionOwnership ?? createVersionOwnership(),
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
  try {
    const refresh = await runtime.refresh();
    if (!refresh.success) throw new Error(`Pylons refresh failed: ${refresh.error.code}`);
    const snapshots = runtime.snapshots();
    rejectedSelections(snapshots, definitions, report);
    const actions = discoverTitleActions(runtime.metadata(), snapshots, plan, report);
    return { runtime, actions, findings, loadAttempts: () => loadAttempts };
  } catch (error) {
    await runtime.shutdown();
    throw error;
  }
}
