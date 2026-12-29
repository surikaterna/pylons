import { type Cancellation, type Capability, type JsonValue, snapshotJson } from "@pylons/contracts";
import type { Runtime } from "../../../../packages/core/src/index.ts";
import { contract, object } from "./guards.ts";

function capability(value: unknown): value is Capability {
  return object(value) && typeof value.capabilityId === "string" && value.contractVersion === "1";
}

type Options = { intents?: ReadonlyMap<string, readonly string[]>; beforePublish?: () => Promise<void> };

function providerSnapshot(runtime: Runtime, target: Capability) {
  // The local extractor assigns each extension its own pluginId.extensionId capability.
  return runtime.snapshots().find(({ generation, extensionId }) => `${generation.definition.pluginId}.${extensionId}` === target.capabilityId);
}

function providerReady(runtime: Runtime, target: Capability, generationId: string | undefined) {
  if (!runtime.metadata().length) return false;
  const provider = providerSnapshot(runtime, target);
  return provider?.state === "ready" && provider.generation.generationId === generationId;
}

export function workspace(runtime: Runtime, options: Options = {}) {
  let live = true;
  const list = () => (live ? runtime.metadata().flatMap((entry) => entry.contributions) : []);
  const find = (kind: string, id: string) => list().find((item) => item.kind === kind && item.id === id);

  async function call(target: Capability, value: unknown, cancellation: Cancellation): Promise<JsonValue> {
    const guard = contract(target.capabilityId);
    const input = snapshotJson(value);
    if (!guard?.input(input)) throw Error("invalid input");
    const generationId = providerSnapshot(runtime, target)?.generation.generationId;
    const current = () => !cancellation.cancelled && live && providerReady(runtime, target, generationId);
    if (!generationId || cancellation.cancelled || !live || !(await runtime.demand(target, cancellation)).success || !current()) throw Error("unavailable");
    const result = await runtime.invoke(target, input, { cancellation });
    if (!result.success) throw Error(result.error.code);
    const output = snapshotJson(result.data);
    if (!guard.output(output)) throw Error("invalid output");
    await options.beforePublish?.();
    // Core may already have returned success when host authority changes.
    if (!current()) throw Error("stale result");
    return output;
  }

  return {
    list,
    theme: (id: string) => find("ghost:theme", id)?.metadata,
    resolve(intent: string) {
      const candidates = options.intents?.get(intent) ?? [];
      const matches = list().filter((item) => item.kind === "ghost:view" && candidates.includes(item.id));
      if (matches.length !== 1) return { kind: matches.length ? "ambiguous" : "unresolved" };
      return { kind: "resolved", id: matches[0]?.id };
    },
    async open(id: string, input: unknown, cancellation: Cancellation) {
      const metadata = find("ghost:view", id)?.metadata;
      const required = object(metadata) && metadata.requires;
      if (!Array.isArray(required) || required.length !== 1 || !capability(required[0])) throw Error("missing view target");
      return call(required[0], input, cancellation);
    },
    async action(id: string, input: unknown, cancellation: Cancellation) {
      const target = find("ghost:action", id)?.provider;
      if (!capability(target)) throw Error("missing action target");
      return call(target, input, cancellation);
    },
    close(revoke = false) {
      live = false;
      return revoke ? runtime.revoke() : runtime.shutdown();
    },
  };
}
