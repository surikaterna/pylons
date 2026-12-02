import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { ArtifactLoader, Cancellation, PluginFactory } from "@pylons/contracts";
import { parseResolvedPlan } from "@pylons/contracts";
import { createRuntime, createVersionOwnership } from "@pylons/core";
import { type Command, counterCapability } from "./protocol.ts";

type Stage = Extract<Command, { kind: "stage" }>;
const scope = { hostId: "local-server", tenantId: "counter-dev" };
const context = { scope, authorizationId: "trusted-local-counter" };
const versionOwnership = createVersionOwnership();
const bounds = { source: 2000, policy: 2000, load: 2000, activation: 2000, invocation: 35_000, replacement: 2000, cleanup: 2000 };
export const cancellation: Cancellation = { cancelled: false, onCancel: () => ({ dispose() {} }) };

function planFor(build: Stage, locator: string) {
  // The shared version owner forbids changing evaluated bytes under a previously used definition identity.
  const definition = { pluginId: `counter-${build.digest}`, definitionVersion: build.digest };
  const revision = `local-save-${build.epoch}`;
  const extension = {
    id: "counter",
    artifactKey: "counter",
    hosts: ["server"],
    hostContractVersion: "1",
    provides: [counterCapability],
    dependencies: [],
    activation: { kind: "startup" },
  };
  const binding = {
    extensionId: extension.id,
    artifactKey: extension.artifactKey,
    artifactVersion: build.digest,
    locator,
    loaderId: "local-counter-build",
    integrity: { algorithm: "sha256", digest: build.digest },
  };
  const expires = Date.now() + 60 * 60 * 1000;
  const parsed = parseResolvedPlan({
    schemaVersion: 1,
    inventory: {
      schemaVersion: 1,
      scope,
      revision,
      validity: { freshUntil: expires, authorizedUntil: expires },
      installations: [{ definition, enabled: true, selectedExtensions: [extension.id], operatorBindings: [binding] }],
    },
    definitions: [{ schemaVersion: 1, identity: { ...definition, name: "Startup counter" }, contributions: [], extensions: [extension], dependencies: [] }],
    configs: [{ schemaVersion: 1, scope, revision, definition, values: {} }],
    provenance: { sourceId: "local-save", revision, authorizationId: context.authorizationId },
  });
  if (!parsed.success) throw new Error("invalid local plan");
  return parsed.data;
}

function isFactory(value: unknown): value is PluginFactory {
  return typeof value === "object" && value !== null && "activate" in value && typeof value.activate === "function";
}

function startupWork() {
  let pending = 0;
  let crossedDeadline = false;
  return {
    async track<T>(work: () => Promise<T>): Promise<T> {
      pending++;
      try {
        return await work();
      } finally {
        pending--;
      }
    },
    schedule(delay: number, callback: () => void) {
      const id = setTimeout(() => {
        // Core can wait for cleanup after a deadline, during which late work can settle.
        if (pending !== 0) crossedDeadline = true;
        callback();
      }, delay);
      return { dispose: () => clearTimeout(id) };
    },
    assertSettled() {
      if (pending !== 0 || crossedDeadline) throw new Error("candidate startup work unsettled at rollback or deadline; restart the session");
    },
  };
}

function localLoader(build: Stage, locator: string, work: ReturnType<typeof startupWork>): ArtifactLoader {
  return {
    load(request) {
      return work.track<Awaited<ReturnType<ArtifactLoader["load"]>>>(async () => {
        const actual = createHash("sha256")
          .update(await readFile(build.artifact))
          .digest("hex");
        if (request.binding.locator !== locator || actual !== request.binding.integrity.digest) {
          return { success: false, error: { code: "integrity-mismatch" } };
        }
        const module: unknown = await import(locator);
        const make = typeof module === "object" && module !== null && "factoryFor" in module ? module.factoryFor : undefined;
        const factory: unknown = typeof make === "function" ? make(counterCapability) : undefined;
        if (!isFactory(factory)) return { success: false, error: { code: "invalid-factory" } };
        return { success: true, data: { activate: (context) => work.track(() => factory.activate(context)) } };
      });
    },
  };
}

export function candidate(build: Stage) {
  const locator = pathToFileURL(build.artifact).href;
  const plan = planFor(build, locator);
  const work = startupWork();
  const runtime = createRuntime({
    context,
    host: "server",
    hostContractVersion: "1",
    versionOwnership,
    bounds,
    source: {
      async read() {
        return { success: true, data: plan };
      },
    },
    loader: localLoader(build, locator, work),
    policy: {
      async evaluate(request) {
        if (request.host !== "server" || request.binding?.locator !== locator) return { kind: "deny", code: "untrusted" };
        return { kind: "allow" };
      },
    },
    authority: {
      async authorize({ invocation }) {
        const fromFeed = invocation.principal.subjectId === "host-feed" && invocation.credential.reference === context.authorizationId;
        return { kind: fromFeed ? "allow" : "deny" };
      },
    },
    clock: { now: Date.now, schedule: work.schedule },
    observer: { observe() {} },
    diagnostics: {
      write(diagnostic) {
        console.error(diagnostic.code);
      },
    },
    supportedContributionKinds: [],
    securityStartupCapabilities: [],
    hostCapabilities: [],
  });
  return { runtime, assertSettled: work.assertSettled };
}
