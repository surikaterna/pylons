import { type ArtifactLoader, type Capability, type Extension, parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import { createRuntime, createVersionOwnership, type Runtime } from "@pylons/core";
import { createClock } from "@pylons/core/host";
export interface Artifact {
  snapshot?: Capability;
  digest: string;
  locator: string;
  loader: ArtifactLoader;
}
export const capability = { capabilityId: "rename-customer", contractVersion: "1" };
const context = { authorizationId: "trusted-customer-trial" };
const extension: Extension = {
  id: "customers",
  artifactKey: "customers",
  hosts: ["server"],
  hostContractVersion: "1",
  provides: [capability],
  dependencies: [],
  activation: { kind: "startup" },
};

function planFor(revision: string, artifact: Artifact) {
  const service = artifact.snapshot ? { ...extension, provides: [capability, artifact.snapshot] } : extension;
  const definition = { pluginId: `customers-${revision}`, definitionVersion: revision };
  const binding = {
    extensionId: extension.id,
    artifactKey: extension.artifactKey,
    artifactVersion: revision,
    locator: artifact.locator,
    loaderId: "customer-trial",
    integrity: { algorithm: "sha256", digest: artifact.digest },
  } as const;
  const plan = parseResolvedPlan({
    schemaVersion: 3,
    inventory: {
      schemaVersion: 3,
      revision,
      installations: [{ definition, enabled: true, selectedExtensions: [extension.id], operatorBindings: [binding] }],
    },
    definitions: [{ schemaVersion: 1, identity: { ...definition, name: "Customers" }, contributions: [], extensions: [service], dependencies: [] }],
    configs: [{ schemaVersion: 2, revision, definition, values: {} }],
    provenance: { sourceId: "fixture", revision, authorizationId: context.authorizationId },
  } satisfies ResolvedPlan);
  if (!plan.success) throw Error("invalid fixture");
  return { plan: plan.data, binding };
}

export const versionOwnership = createVersionOwnership();

export async function retire(runtime: Runtime) {
  if (!(await runtime.shutdown()).success) throw Error("retirement failed; restart");
}

function startupGuard(trace: string[]) {
  const clock = createClock(globalThis);
  let ambiguous = false;
  return {
    clock: {
      now: clock.now,
      schedule: (delay: number, callback: () => void) =>
        clock.schedule(delay, () => {
          // A deadline can leave plugin work running even if shutdown subsequently succeeds.
          ambiguous = true;
          callback();
        }),
    },
    diagnostics: {
      write(event: { code: string }) {
        if (event.code === "cleanup-failed") ambiguous = true;
        trace.push(event.code);
      },
    },
    assertSettled() {
      if (ambiguous) throw Error("startup unsettled; restart");
    },
  };
}

export function startup(trace: string[], allowed: () => boolean) {
  return async (artifact: Artifact, revision = artifact.digest) => {
    const { plan, binding } = planFor(revision, artifact);
    const guard = startupGuard(trace);
    const runtime = createRuntime({
      context,
      host: "server",
      hostContractVersion: "1",
      versionOwnership,
      bounds: { policy: 2000, load: 2000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 },
      clock: guard.clock,
      policy: {
        async evaluate(request) {
          if (!allowed() || request.binding?.locator !== binding.locator) return { kind: "deny", code: "unauthorized" };
          return { kind: "allow" };
        },
      },
      loader: artifact.loader,
      observer: { observe() {} },
      diagnostics: guard.diagnostics,
      supportedContributionKinds: [],
      securityStartupCapabilities: [],
      hostCapabilities: [],
    });
    let ready = false;
    try {
      const started = (await runtime.apply(plan)).success && (await runtime.startup()).success;
      guard.assertSettled();
      ready = started && current(runtime)?.appliedRevision === revision;
      return ready ? runtime : undefined;
    } finally {
      if (!ready) {
        await retire(runtime);
        guard.assertSettled();
      }
    }
  };
}

export function current(runtime: ReturnType<typeof createRuntime>) {
  const [snapshot] = runtime.snapshots();
  return snapshot?.extensionId === extension.id && snapshot.state === "ready" ? snapshot.generation : undefined;
}
