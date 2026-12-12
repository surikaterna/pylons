import { type ArtifactBinding, type Cancellation, type PluginFactory, type Provider, parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import { createRuntime, createVersionOwnership } from "@pylons/core";

const ref = { pluginId: "title-fixture", definitionVersion: "1" };
const capability = { capabilityId: "format-title", contractVersion: "1" };
const binding: ArtifactBinding = {
  extensionId: "title",
  artifactKey: "title",
  artifactVersion: "1",
  locator: "https://fixture.invalid/title.js",
  integrity: { algorithm: "sha256", digest: "a".repeat(64) },
  loaderId: "local-fixture",
};
const route = { sourceId: "embedded-title-fixture", revision: "1", authorizationId: "fixture-route" };
const wire: ResolvedPlan = {
  schemaVersion: 3,
  provenance: route,
  inventory: {
    schemaVersion: 3,
    revision: route.revision,
    installations: [{ definition: ref, enabled: true, selectedExtensions: ["title"], operatorBindings: [binding] }],
  },
  definitions: [
    {
      schemaVersion: 1,
      identity: { ...ref, name: "Title fixture" },
      contributions: [],
      dependencies: [],
      extensions: [
        {
          id: "title",
          artifactKey: "title",
          hosts: ["cli"],
          hostContractVersion: "1",
          provides: [capability],
          activation: { kind: "demand-capability", capability },
          dependencies: [],
        },
      ],
    },
  ],
  configs: [{ schemaVersion: 2, revision: route.revision, definition: ref, values: {} }],
};

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const parsed = parseResolvedPlan(wire);
if (!parsed.success) throw new Error("Invalid embedded fixture plan");
const { provenance } = parsed.data;
check(provenance.sourceId === route.sourceId && provenance.authorizationId === route.authorizationId, "Plan does not belong to this route");
const selection = parsed.data.inventory.installations[0];
const approvedBinding = selection?.operatorBindings[0];
if (!approvedBinding) throw new Error("Missing fixture binding");

const started = Promise.withResolvers<Cancellation>();
const finish = Promise.withResolvers<string>();
const counts = { loads: 0, calls: 0, cleanups: 0 };
const deadlineMs = 5_000;
let grantActive = true;
const runtime = createRuntime({
  context: { authorizationId: route.authorizationId },
  host: "cli",
  hostContractVersion: "1",
  policy: {
    async evaluate(request) {
      const approved = grantActive && request.selection === selection && request.binding === approvedBinding;
      return approved ? { kind: "allow" } : { kind: "deny", code: "unauthorized" };
    },
  },
  loader: {
    async load(request) {
      check(grantActive && request.binding === approvedBinding, "Unexpected load");
      counts.loads++;
      return { success: true, data: { activate } };
    },
  },
  clock: {
    now: Date.now,
    schedule(delay, callback) {
      const timer = setTimeout(callback, delay);
      return {
        dispose() {
          clearTimeout(timer);
        },
      };
    },
  },
  bounds: { policy: deadlineMs, load: deadlineMs, activation: deadlineMs, invocation: deadlineMs, replacement: deadlineMs, cleanup: deadlineMs },
  observer: { observe() {} },
  diagnostics: { write() {} },
  supportedContributionKinds: [],
  securityStartupCapabilities: [],
  hostCapabilities: [],
  versionOwnership: createVersionOwnership(),
});

const invokeFixture: Provider["invoke"] = async (input, { cancellation }) => {
  counts.calls++;
  if (input === "hold") {
    started.resolve(cancellation);
    // Deliberately finish after cancellation to verify Core suppresses the result.
    return { success: true, data: await finish.promise };
  }
  if (typeof input !== "string") return { success: false, error: { code: "provider-failed" } };
  return { success: true, data: input.trim().toUpperCase() };
};

const activate: PluginFactory["activate"] = async ({ providers }) => {
  check(providers.register(capability, { invoke: invokeFixture }).success, "Could not register title capability");
  return {
    success: true,
    data: {
      async cleanup() {
        counts.cleanups++;
        return { success: true, data: undefined };
      },
    },
  };
};

const localGrant = Symbol("fixture caller");
// This local caller has no independent cancellation source; Core supplies linked cancellation.
const cancellation: Cancellation = { cancelled: false, onCancel: () => ({ dispose() {} }) };
const denied: { success: false; error: { code: "denied" } } = { success: false, error: { code: "denied" } };
const isAllowed = (grant: symbol) => grantActive && grant === localGrant;

async function formatTitle(grant: symbol, title: string) {
  if (!isAllowed(grant)) return denied;
  const ready = await runtime.demand(capability, cancellation);
  if (!isAllowed(grant)) return denied;
  if (!ready.success) return ready;
  return runtime.invoke(capability, title, { cancellation });
}

try {
  check((await runtime.apply(parsed.data)).success, "Apply failed");
  check(counts.loads === 0, "Applying the plan must not load code");
  const foreign = await formatTitle(Symbol("other caller"), "Draft");
  check(!foreign.success && foreign.error.code === "denied" && counts.loads === 0, "Foreign caller reached demand");
  const result = await formatTitle(localGrant, " draft ");
  check(result.success && result.data === "DRAFT" && counts.loads === 1 && counts.calls === 1, "Title action failed");

  const pending = formatTitle(localGrant, "hold");
  const running = await Promise.race([started.promise, pending.then(() => undefined)]);
  if (!running || running.cancelled) throw new Error("Expected an active invocation before revocation");

  grantActive = false;
  const revoked = runtime.revoke();
  check(running.cancelled, "Revocation did not signal invocation cancellation");
  finish.resolve("late result");
  check(!(await pending).success, "Revoked invocation published a result");
  check((await revoked).success && counts.cleanups === 1, "Revocation cleanup failed");
  check(!(await formatTitle(localGrant, "Next")).success, "Host accepted a withdrawn grant");
  check(!(await runtime.invoke(capability, "Next", { cancellation })).success, "Core accepted an invocation after revocation");
  check(counts.loads === 1 && counts.calls === 2, "Old work reached the loader or provider");
} finally {
  finish.resolve("late result");
  check((await runtime.shutdown()).success, "Shutdown failed");
}

console.log("PASS: plan applied without loading; title action ran; revocation cancelled pending work and blocked new work.");
