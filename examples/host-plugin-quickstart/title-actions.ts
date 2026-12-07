import type { ArtifactBinding, Capability, Contribution, DefinitionRef, Extension, ResolvedPlan, RuntimeSnapshot } from "@pylons/contracts";
import type { MetadataEntry } from "@pylons/core";
import type { ArtifactMapping } from "@pylons/loader-mf/browser";
import type { Finding } from "./diagnostics.js";
import { sameBinding } from "./local-plan.js";
import { sameCapability, sameDefinition, titleAction, titlePoint } from "./title-contract.js";

export interface TitleAction {
  readonly id: string;
  readonly label: string;
  readonly definition: DefinitionRef;
  readonly provider: Capability;
}

export interface SelectedTitleAction extends TitleAction {
  readonly binding: ArtifactBinding;
}

export interface PresentedAction extends TitleAction {
  readonly definitionSha256: string;
  readonly mapping: ArtifactMapping;
}

export function sameMapping(left: ArtifactMapping, right: ArtifactMapping): boolean {
  return (
    sameBinding(left.binding, right.binding) &&
    left.host === right.host &&
    left.publisherId === right.publisherId &&
    left.container === right.container &&
    left.expose === right.expose &&
    left.exportName === right.exportName &&
    left.profile === right.profile &&
    left.executableFiles.length === right.executableFiles.length &&
    left.executableFiles.every((file, index) => file === right.executableFiles[index])
  );
}

export function sameAction(left: PresentedAction, right: PresentedAction): boolean {
  return (
    left.id === right.id &&
    sameDefinition(left.definition, right.definition) &&
    left.definitionSha256 === right.definitionSha256 &&
    sameCapability(left.provider, right.provider) &&
    sameMapping(left.mapping, right.mapping)
  );
}

interface SelectedExtension {
  readonly snapshot: RuntimeSnapshot;
  readonly extension: Extension;
  readonly binding: ArtifactBinding | undefined;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pointMetadata(value: unknown) {
  if (!object(value) || value.pointId !== titlePoint.id || value.pointVersion !== titlePoint.version) return;
  const { label, owner } = value;
  if (typeof label !== "string" || !label.trim() || label.length > 100 || !object(owner)) return;
  if (typeof owner.pluginId !== "string" || typeof owner.definitionVersion !== "string") return;
  return { label, owner: { pluginId: owner.pluginId, definitionVersion: owner.definitionVersion } };
}

function pointOwners(metadata: readonly MetadataEntry[], snapshots: readonly RuntimeSnapshot[], report: (finding: Finding) => void): DefinitionRef[] {
  const owners: DefinitionRef[] = [];
  for (const entry of metadata) {
    for (const contribution of entry.contributions.filter(({ kind }) => kind === titlePoint.kind)) {
      const point = pointMetadata(contribution.metadata);
      const declarationOnly = snapshots.some(({ generation, state }) => sameDefinition(generation.definition, entry) && state === "declaration-only");
      if (point && sameDefinition(point.owner, entry) && contribution.id === titlePoint.id && !contribution.provider && declarationOnly) {
        owners.push(point.owner);
      } else {
        report({ code: "wrong-point", pluginId: entry.pluginId, contributionId: contribution.id });
      }
    }
  }
  return owners;
}

function selectedExtensions(plan: ResolvedPlan, snapshots: readonly RuntimeSnapshot[]): SelectedExtension[] {
  // Cold eligible extensions are blocked until demand; even dependency-blocked
  // selections count towards Pylons capability ambiguity.
  return snapshots.flatMap((snapshot) => {
    if ((snapshot.state !== "blocked" && snapshot.state !== "ready") || snapshot.extensionId === undefined) return [];
    const definition = plan.definitions.find(({ identity }) => sameDefinition(identity, snapshot.generation.definition));
    const extension = definition?.extensions.find(({ id }) => id === snapshot.extensionId);
    const installation = plan.inventory.installations.find(({ definition }) => sameDefinition(definition, snapshot.generation.definition));
    const binding = installation?.operatorBindings.find(({ extensionId }) => extensionId === snapshot.extensionId);
    return extension ? [{ snapshot, extension, binding }] : [];
  });
}

function matchingAction(entry: MetadataEntry, contribution: Contribution, owners: readonly DefinitionRef[], selected: readonly SelectedExtension[]) {
  const point = pointMetadata(contribution.metadata);
  if (!point) return "wrong-point";
  if (owners.length > 1) return "duplicate-point-owner";
  const owner = owners[0];
  if (!owner) return "missing-point-owner";
  if (!sameDefinition(point.owner, owner)) return "wrong-point";

  const provider = contribution.provider;
  if (!provider || provider.contractVersion !== titleAction.version) return "unsupported-contract";
  const providers = selected.filter(({ extension }) => extension.provides.some((value) => sameCapability(value, provider)));
  if (providers.length > 1) return "duplicate-provider";
  const candidate = providers[0];
  if (!candidate?.binding || !matchesSelection(candidate, entry, owner, provider)) return "provider-mismatch";
  return {
    id: contribution.id,
    label: point.label,
    definition: { pluginId: entry.pluginId, definitionVersion: entry.definitionVersion },
    provider,
    binding: candidate.binding,
  };
}

function matchesSelection({ snapshot, extension }: SelectedExtension, ref: DefinitionRef, owner: DefinitionRef, provider: Capability): boolean {
  return (
    sameDefinition(snapshot.generation.definition, ref) &&
    !snapshot.failureCode &&
    extension.activation.kind === "demand-capability" &&
    sameCapability(extension.activation.capability, provider) &&
    extension.dependencies.some((edge) => edge.required && edge.kind === "plugin" && sameDefinition(edge.definition, owner))
  );
}

export function discoverTitleActions(
  metadata: readonly MetadataEntry[],
  snapshots: readonly RuntimeSnapshot[],
  plan: ResolvedPlan,
  report: (finding: Finding) => void,
): readonly SelectedTitleAction[] {
  const owners = pointOwners(metadata, snapshots, report);
  if (owners.length > 1) report({ code: "duplicate-point-owner" });
  const selected = selectedExtensions(plan, snapshots);
  const candidates = metadata.flatMap((entry) =>
    entry.contributions
      .filter(({ kind }) => kind === titleAction.kind)
      .flatMap((contribution) => {
        const match = matchingAction(entry, contribution, owners, selected);
        if (typeof match !== "string") return [match];
        report({ code: match, pluginId: entry.pluginId, contributionId: contribution.id });
        return [];
      }),
  );
  return candidates.filter(({ id, definition, provider }) => {
    if (candidates.filter((action) => sameCapability(action.provider, provider)).length > 1) {
      report({ code: "duplicate-provider", pluginId: definition.pluginId, contributionId: id });
    } else if (candidates.filter((action) => action.id === id).length > 1) {
      report({ code: "duplicate-action", pluginId: definition.pluginId, contributionId: id });
    } else return true;
    return false;
  });
}
