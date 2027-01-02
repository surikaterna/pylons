import type { Capability, Contribution, DefinitionRef, ParsedResolvedPlan } from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";
import type { MetadataEntry, Runtime } from "@pylons/core";

const cancellation = fromAbortSignal(new AbortController().signal);
export type Kind = "ghost:view" | "redemeine:projection";

function exact(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return (
    typeof value === "object" && !!value && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k))
  );
}

function interpret(kind: Kind, data: unknown) {
  if (kind === "ghost:view") {
    if (!exact(data, "title") || typeof data.title !== "string") return;
    const title = data.title;
    if (title.length > 256 || !title.trim() || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(title)) return;
    return (score: number) => `${title}: ${score}`;
  }
  if (!exact(data, "field") || data.field !== "score") return;
  const field = data.field;
  return (score: number) => ({ [field]: score });
}

function read(kind: Kind, entry: Contribution) {
  const { metadata } = entry;
  if (entry.kind !== kind || entry.provider || !exact(metadata, "data", "requires")) return;
  if (!Array.isArray(metadata.requires) || metadata.requires.length !== 1) return;
  const target: unknown = metadata.requires[0];
  if (!exact(target, "capabilityId", "contractVersion")) return;
  const { capabilityId, contractVersion } = target;
  if (typeof capabilityId !== "string" || contractVersion !== "1") return;
  const render = interpret(kind, metadata.data);
  if (render) return { render, capability: { capabilityId, contractVersion } };
}

function sameOwner(left: DefinitionRef, right: DefinitionRef) {
  return left.pluginId === right.pluginId && left.definitionVersion === right.definitionVersion;
}

function provider(runtime: Runtime, plan: ParsedResolvedPlan, owner: MetadataEntry, capability: Capability) {
  const matches = (item: Capability) => item.capabilityId === capability.capabilityId && item.contractVersion === capability.contractVersion;
  const snapshots = runtime.snapshots();
  const candidates = plan.inventory.installations.flatMap((installation) => {
    const definition = plan.definitions.find((item) => sameOwner(item.identity, installation.definition));
    if (!installation.enabled || !definition) return [];
    return definition.extensions
      .filter((extension) => installation.selectedExtensions.includes(extension.id) && extension.provides.some(matches))
      .map((extension) => ({ extension, installation }));
  });
  const [candidate] = candidates;
  if (!candidate || candidates.length !== 1) return;
  const { extension, installation } = candidate;
  if (!sameOwner(owner, installation.definition) || capability.capabilityId !== `${owner.pluginId}.${extension.id}`) return;
  if (extension.activation.kind !== "demand-capability" || !matches(extension.activation.capability)) return;
  const snapshot = snapshots.find((item) => sameOwner(owner, item.generation.definition) && item.extensionId === extension.id);
  if (!snapshot || snapshot.failureCode || (snapshot.state !== "blocked" && snapshot.state !== "ready")) return;
  return snapshot.generation.generationId;
}

function resolve(runtime: Runtime, plan: ParsedResolvedPlan, kind: Kind) {
  const entries = runtime.metadata().flatMap((owner) => owner.contributions.filter((entry) => entry.kind === kind).map((entry) => ({ owner, entry })));
  const [only] = entries;
  if (!only || entries.length !== 1) return;
  const parsed = read(kind, only.entry);
  if (!parsed) return;
  const generation = provider(runtime, plan, only.owner, parsed.capability);
  if (generation) return { ...parsed, generation };
}

// A contribution ID (or even the same parsed plan) can recur after withdrawal.
export function discover(runtime: Runtime, current: () => ParsedResolvedPlan, kind: Kind) {
  const plan = current();
  const found = resolve(runtime, plan, kind);
  if (!found) return;
  const live = () => current() === plan && resolve(runtime, plan, kind)?.generation === found.generation;
  return async (value: number) => {
    if (!live()) return;
    const demand = await runtime.demand(found.capability, cancellation);
    if (!demand.success || !live()) return;
    const result = await runtime.invoke(found.capability, { value }, { cancellation });
    if (!live() || !result.success || !exact(result.data, "score")) return;
    const { score } = result.data;
    if (typeof score === "number" && Number.isFinite(score)) return found.render(score);
  };
}
