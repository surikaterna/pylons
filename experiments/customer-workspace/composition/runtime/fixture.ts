import { type PluginFactory, parseResolvedPlan, type ResolvedPlan } from "@pylons/contracts";
import { createClock } from "../../../../packages/core/src/host.ts";
import { createVersionOwnership } from "../../../../packages/core/src/index.ts";
import { implementationRef } from "../implementation.ts";
import { channel, type Factory } from "./channel.ts";
import { resolver } from "./resolver.ts";

export type Format = (text: string) => string;
export const ref = implementationRef<Format>("orders.format", "1.0.0");
const wire = channel(ref);
const context = { authorizationId: "composition" };
const definition = { pluginId: "orders", definitionVersion: "1.0.0" };
const extensionId = "implementation";
const revision = "local";
function localPlan<T>({ ref, capability }: ReturnType<typeof channel<T>>, host: "server" | "browser") {
  const binding = {
    extensionId,
    artifactKey: ref.id,
    artifactVersion: revision,
    loaderId: "local",
    locator: `memory:${ref.id}`,
    integrity: { algorithm: "sha256", digest: "a".repeat(64) },
  } as const;
  const extension = {
    id: extensionId,
    artifactKey: ref.id,
    hosts: [host],
    hostContractVersion: "1",
    provides: [capability],
    dependencies: [],
    activation: { kind: "demand-capability", capability },
  } as const;
  const parsed = parseResolvedPlan({
    schemaVersion: 3,
    inventory: { schemaVersion: 3, revision, installations: [{ definition, enabled: true, selectedExtensions: [extensionId], operatorBindings: [binding] }] },
    definitions: [
      {
        schemaVersion: 1,
        identity: { ...definition, name: "Orders" },
        contributions: [{ id: ref.id, kind: "private:implementation", required: true, metadata: { version: ref.version }, provider: capability }],
        extensions: [extension],
        dependencies: [],
      },
    ],
    configs: [{ schemaVersion: 2, revision, definition, values: {} }],
    provenance: { sourceId: "local", revision, ...context },
  } satisfies ResolvedPlan);
  if (!parsed.success) throw Error(JSON.stringify(parsed.error));
  return parsed.data;
}
let standalone: ReturnType<typeof createVersionOwnership> | undefined;

function standaloneOwner() {
  standalone ??= createVersionOwnership();
  return standalone;
}

export abstract class LocalTrial<T> {
  constructor(readonly port: ReturnType<typeof channel<T>>) {}
  abstract readonly make: Factory<T>;
  allowed = true;
  deny = false;
  failActivation = false;
  loads = 0;
  starts = 0;
  stops = 0;
  calls = 0;
  created = 0;
  disposed = 0;
  failures = 0;
  withdraw = () => {};
  beforePublish: (() => Promise<void>) | undefined;
  provide: Parameters<typeof this.port.provider>[0] = async (offer) => offer(this.make);
  readonly plugin: PluginFactory = {
    activate: async (scope) => {
      this.starts++;
      const registration = scope.providers.register(
        this.port.capability,
        this.port.provider((offer, cancellation) => {
          this.calls++;
          return this.provide(offer, cancellation);
        }),
      );
      if (!registration.success || this.failActivation) return { success: false, error: { code: "initialization-failed" } };
      this.withdraw = () => registration.data.dispose();
      return {
        success: true,
        data: {
          cleanup: async () => {
            this.stops++;
            registration.data.dispose();
            return { success: true, data: undefined };
          },
        },
      };
    },
  };
}

export async function installLocal<T>(trial: LocalTrial<T>, kind: "server" | "browser", versionOwnership = standaloneOwner()) {
  const plan = localPlan(trial.port, kind);
  const approved = plan.inventory.installations[0]?.operatorBindings[0];
  const host = resolver(
    trial.port,
    {
      context,
      host: kind,
      hostContractVersion: "1",
      clock: createClock(globalThis),
      versionOwnership,
      loader: {
        async load(request) {
          trial.loads++;
          if (request.binding !== approved) return { success: false, error: { code: "denied" } };
          return { success: true, data: trial.plugin };
        },
      },
      policy: {
        async evaluate(request) {
          if (trial.deny || request.binding !== approved) return { kind: "deny", code: "unauthorized" };
          return { kind: "allow" };
        },
      },
      bounds: { policy: 2000, load: 2000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 },
      supportedContributionKinds: ["private:implementation"],
      hostCapabilities: [],
      securityStartupCapabilities: [],
      diagnostics: { write() {} },
    },
    {
      pluginId: definition.pluginId,
      extensionId,
      allowed: () => trial.allowed,
      valid: (value) => typeof value === "function",
      beforePublish: async () => trial.beforePublish?.(),
      cleanupFailed: () => {
        trial.failures++;
      },
    },
  );
  const apply = () => host.runtime.apply(plan);
  if (!(await apply()).success) throw Error("apply failed");
  return { ...host, apply };
}

export class Trial extends LocalTrial<Format> {
  constructor() {
    super(wire);
  }
  make = () => {
    const serial = ++this.created;
    return {
      implementation: (text: string) => `${serial}:${text}`,
      dispose: () => {
        this.disposed++;
      },
    };
  };
}

export function install(trial: Trial) {
  return installLocal(trial, "server");
}
