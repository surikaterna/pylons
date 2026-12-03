import type { PluginDefinition, RuntimeSnapshot } from "@pylons/contracts";
import { createRuntime, createVersionOwnership } from "@pylons/core";
import type { Finding } from "./diagnostics.js";
import { localClock, localContext } from "./fixture-context.js";
import { localPlan, localPolicy, localSource, parseCatalog } from "./local-plan.js";
import type { Approval } from "./operator-catalog.js";
import { discoverTitleActions } from "./title-actions.js";
import { sameDefinition, titleAction, titlePoint } from "./title-contract.js";

const kinds: readonly string[] = [titlePoint.kind, titleAction.kind];
const bounds = { source: 2000, policy: 2000, load: 2000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 };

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

export async function inspectTitles(packageDocuments: readonly unknown[], approvals: readonly Approval[]) {
  const definitions = parseCatalog(packageDocuments);
  const plan = localPlan(definitions, approvals, localContext, localClock.now());
  const findings: Finding[] = [];
  const report = (finding: Finding) => findings.push(finding);
  let loadAttempts = 0;
  const runtime = createRuntime({
    context: localContext,
    host: "browser",
    hostContractVersion: "1",
    source: localSource(plan, localContext),
    policy: localPolicy(approvals, localContext),
    supportedContributionKinds: kinds,
    clock: localClock,
    bounds,
    securityStartupCapabilities: [],
    hostCapabilities: [],
    versionOwnership: createVersionOwnership(),
    observer: { observe() {} },
    diagnostics: { write: ({ code }) => report({ code }) },
    authority: {
      async authorize() {
        return { kind: "deny" };
      },
    },
    loader: {
      async load() {
        loadAttempts++;
        return { success: false, error: { code: "denied" } };
      },
    },
  });
  try {
    const refresh = await runtime.refresh();
    if (!refresh.success) throw new Error(`Pylons refresh failed: ${refresh.error.code}`);
    const snapshots = runtime.snapshots();
    rejectedSelections(snapshots, definitions, report);
    const actions = discoverTitleActions(runtime.metadata(), snapshots, plan, report);
    return { actions, findings, loadAttempts };
  } finally {
    await runtime.shutdown();
  }
}
