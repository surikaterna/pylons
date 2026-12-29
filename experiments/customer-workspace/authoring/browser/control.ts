import { type DiagnosticSink, parsePluginDefinition, parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import { createClock } from "../../../../packages/core/src/host.ts";
import { createRuntime, createVersionOwnership } from "../../../../packages/core/src/index.ts";
import { createBrowserLoader } from "../../../../packages/loader-mf/src/browser.ts";
import { browserOptions } from "../artifacts/operator.ts";

const context = { authorizationId: "customer-browser" };
const revision = "browser-1";
// The pinned test remotes expect a trace array even without the Chromium driver.
globalThis.customerTrace = [];

async function discover(diagnostics: DiagnosticSink) {
  const parsed = parsePluginDefinition(await (await fetch("/definition.json")).json());
  if (!parsed.success) throw Error("invalid discovery");
  const plugin = parsed.data;
  const options = browserOptions(plugin, Number(location.port), diagnostics);
  const operatorBindings = options.mappings.map(({ binding }) => binding);
  const { pluginId, definitionVersion } = plugin.identity;
  const definition = { pluginId, definitionVersion };
  const selectedExtensions = plugin.extensions.map(({ id }) => id);
  const plan = parseResolvedPlan({
    schemaVersion: 3,
    inventory: { schemaVersion: 3, revision, installations: [{ definition, enabled: true, selectedExtensions, operatorBindings }] },
    definitions: [plugin],
    configs: [{ schemaVersion: 2, revision, definition, values: {} }],
    provenance: { sourceId: "fixture", revision, ...context },
  } satisfies ResolvedPlan);
  if (!plan.success) throw Error(JSON.stringify(plan.error));
  return { options, plan: plan.data };
}

// Both size entries expose the installed runtime, including direct demand and invocation.
export async function install(diagnostics: DiagnosticSink) {
  const { options, plan } = await discover(diagnostics);
  const approved = new Set(plan.inventory.installations.flatMap((item) => item.operatorBindings));
  const runtime = createRuntime({
    context,
    host: "browser",
    hostContractVersion: "1",
    clock: createClock(globalThis),
    versionOwnership: createVersionOwnership(),
    loader: createBrowserLoader(options),
    policy: {
      async evaluate({ binding }) {
        if (!binding || !approved.has(binding)) return { kind: "deny", code: "unauthorized" };
        return { kind: "allow" };
      },
    },
    bounds: { policy: 2000, load: 5000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 },
    supportedContributionKinds: ["ghost:view", "ghost:theme", "ghost:action"],
    hostCapabilities: [],
    securityStartupCapabilities: [],
    observer: { observe() {} },
    diagnostics,
  });
  if (!(await runtime.apply(plan)).success) {
    await runtime.shutdown();
    throw Error("apply failed");
  }
  return runtime;
}
