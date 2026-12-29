import { type ArtifactLoader, type Cancellation, parsePluginDefinition, parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import { createClock } from "../../../../packages/core/src/host.ts";
import { createRuntime, createVersionOwnership } from "../../../../packages/core/src/index.ts";
import { createBrowserLoader, type LoaderOptions } from "../../../../packages/loader-mf/src/browser.ts";
import { browserOptions } from "../artifacts/operator.ts";
import { workspace } from "../runtime/host.ts";

export type Mode = "normal" | "denied" | "missing" | "invalid" | "corrupt";
const context = { authorizationId: "customer-browser" };
const revision = "browser-1";
const active: Cancellation = { cancelled: false, onCancel: () => ({ dispose() {} }) };
const loads: string[] = [];
const diagnostics: string[] = [];
const sink = { write: ({ code }: { code: string }) => diagnostics.push(code) };

async function discover(mode: Mode) {
  const parsed = parsePluginDefinition(await (await fetch("/definition.json")).json());
  if (!parsed.success) throw Error("invalid discovery");
  const plugin = parsed.data;
  const options = browserOptions(plugin, Number(location.port), sink);
  const operatorBindings = options.mappings.map(({ binding }) => {
    if (mode !== "invalid" || binding.extensionId !== "records") return binding;
    return { ...binding, integrity: { ...binding.integrity, digest: "0".repeat(64) } };
  });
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

function observe(options: LoaderOptions, mode: Mode): ArtifactLoader {
  const mappings = options.mappings.filter(({ binding }) => mode !== "missing" || binding.extensionId !== "records");
  const loader = createBrowserLoader({ ...options, mappings });
  return {
    async load(request) {
      const result = await loader.load(request);
      loads.push(`${request.binding.extensionId} ${result.success ? "ok" : result.error.code}`);
      return result;
    },
  };
}

async function install(mode: Mode) {
  const { options, plan } = await discover(mode);
  const approved = new Set(plan.inventory.installations.flatMap((item) => item.operatorBindings));
  // Change authorization only after all siblings have been admitted.
  let denyRecords = false;
  const runtime = createRuntime({
    context,
    host: "browser",
    hostContractVersion: "1",
    clock: createClock(globalThis),
    versionOwnership: createVersionOwnership(),
    loader: observe(options, mode),
    policy: {
      async evaluate({ binding }) {
        if (!binding || !approved.has(binding) || (denyRecords && binding.extensionId === "records")) return { kind: "deny", code: "unauthorized" };
        return { kind: "allow" };
      },
    },
    bounds: { policy: 2000, load: 5000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 },
    supportedContributionKinds: ["ghost:view", "ghost:theme", "ghost:action"],
    hostCapabilities: [],
    securityStartupCapabilities: [],
    observer: { observe() {} },
    diagnostics: sink,
  });
  if (!(await runtime.apply(plan)).success) {
    await runtime.shutdown();
    throw Error("apply failed");
  }
  denyRecords = mode === "denied";
  return runtime;
}

async function open(mode: Mode) {
  const runtime = await install(mode);
  const intents = new Map([
    ["inspect", ["details"]],
    ["either", ["details", "history"]],
  ]);
  const host = workspace(runtime, { intents });
  return {
    metadata: () => ({
      selected: runtime
        .snapshots()
        .map(({ extensionId }) => extensionId)
        .sort(),
      list: host.list().map(({ id }) => id),
      theme: host.theme("ink"),
      intents: ["inspect", "unknown", "either"].map((id) => host.resolve(id)),
    }),
    startup: async () => (await runtime.startup()).success,
    details: () => host.open("details", { id: "1" }, active),
    repeat: () => host.open("details", { id: "2" }, active),
    history: () => host.open("history", { id: "1" }, active),
    rename: () => host.action("rename", { id: "1", name: " Grace ", expectedRevision: 1 }, active),
    missing: () => host.open("unknown", { id: "1" }, active),
    close: async () => (await host.close()).success,
  };
}

declare global {
  var customerTrace: string[];
  var customerOpen: typeof open;
  var customer: Awaited<ReturnType<typeof open>>;
  var customerStatus: typeof statusReport;
}

function statusReport() {
  const containers = Object.keys(globalThis).filter((key) => key.startsWith("customer_"));
  return { loads, diagnostics, trace: globalThis.customerTrace, containers, scripts: document.querySelectorAll('script[src^="blob:"]').length };
}

globalThis.customerTrace = [];
globalThis.customerOpen = open;
globalThis.customerStatus = statusReport;
