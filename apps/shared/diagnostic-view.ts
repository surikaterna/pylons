import type { Generation, LifecycleEvent, RuntimeSnapshot } from "@pylons/contracts";
import { tenants } from "./domain.js";
import type { DemoHost } from "./host.js";
import { sourceGuidance } from "./source-outcomes.js";

// Identifiers are opaque display labels, never terminal control sequences or payloads.
export function safeId(value: string): string {
  return value.replace(/[^a-zA-Z0-9._:@/-]/g, "_").slice(0, 96) || "unavailable";
}

function generation({ definition: { pluginId, definitionVersion }, generationId, desiredRevision, appliedRevision }: Generation): Generation {
  return {
    definition: { pluginId: safeId(pluginId), definitionVersion: safeId(definitionVersion) },
    generationId: safeId(generationId),
    desiredRevision: safeId(desiredRevision),
    ...(appliedRevision === undefined ? {} : { appliedRevision: safeId(appliedRevision) }),
  };
}

export function safeSnapshot({ generation: value, state, extensionId, failureCode }: RuntimeSnapshot): RuntimeSnapshot {
  return {
    generation: generation(value),
    state,
    ...(extensionId === undefined ? {} : { extensionId: safeId(extensionId) }),
    ...(failureCode === undefined ? {} : { failureCode }),
  };
}

export function safeEvent(event: LifecycleEvent): LifecycleEvent {
  const { kind } = event;
  if (kind === "state-changed") return { kind, snapshot: safeSnapshot(event.snapshot) };
  const { generation: value, capability, ready } = event;
  return {
    kind,
    generation: generation(value),
    capability: { capabilityId: safeId(capability.capabilityId), contractVersion: safeId(capability.contractVersion) },
    ready,
  };
}

export function historyView(host: DemoHost) {
  const { closing, security, events, sourceOutcomes } = host.diagnosticHistory();
  return {
    closing,
    security,
    events: events.map(({ at, scope, event }) => ({ at, scope, event: safeEvent(event) })),
    sources: sourceOutcomes.map((entry) => ({ ...entry, guidance: sourceGuidance(entry.code) })),
  };
}

export function diagnosticView(host: DemoHost) {
  return {
    host: host.host,
    ...historyView(host),
    plugins: tenants.flatMap((scope) => {
      const { snapshots, metadata } = host.describe(scope);
      return snapshots.map((snapshot) => ({
        scope,
        snapshot: safeSnapshot(snapshot),
        capabilities: metadata
          .find(
            (entry) =>
              entry.pluginId === snapshot.generation.definition.pluginId && entry.definitionVersion === snapshot.generation.definition.definitionVersion,
          )
          ?.contributions.flatMap((entry) => (entry.provider ? [`${safeId(entry.provider.capabilityId)}@${safeId(entry.provider.contractVersion)}`] : [])),
      }));
    }),
  };
}

export function eventLine({ at, scope, event }: ReturnType<typeof historyView>["events"][number]): string {
  const value = event.kind === "state-changed" ? event.snapshot.generation : event.generation;
  const detail =
    event.kind === "state-changed"
      ? `${event.snapshot.state}${event.snapshot.failureCode ? ` / ${event.snapshot.failureCode}` : ""}`
      : `${event.capability.capabilityId}@${event.capability.contractVersion} ready=${event.ready}`;
  return `${new Date(at).toISOString()} ${scope} ${value.definition.pluginId} ${value.generationId} ${event.kind} ${detail}`;
}
