import type { Cancellation, Capability, Dependency } from "@pylons/contracts";
import { capabilityKey, definitionKey } from "./compatibility.js";
import { analyzeDependencies, type DependencyBlock } from "./dependencyplan.js";
import type { Selection } from "./selection.js";
import type { HostCapability } from "./types.js";

export interface Membership {
  readonly selection: Selection;
  readonly required: readonly string[];
  readonly block?: DependencyBlock;
  readonly optionalMissing: boolean;
}

export type Memberships = ReadonlyMap<string, Membership>;

export function capabilitySelections(capability: Capability, membership: Memberships): readonly string[] {
  const matches: string[] = [];
  for (const [id, { selection }] of membership) {
    if (selection.eligible && selection.extension?.provides.some((value) => capabilityKey(value) === capabilityKey(capability))) matches.push(id);
  }
  return matches;
}

function targets(
  dependency: Dependency,
  membership: Memberships,
  hosts: readonly HostCapability[],
  cancellation?: Cancellation,
): readonly string[] | undefined {
  if (dependency.kind === "plugin") {
    const matches: string[] = [];
    for (const [id, { selection }] of membership) {
      if (definitionKey(selection.definition.identity) !== definitionKey(dependency.definition)) continue;
      if (!selection.eligible) return undefined;
      matches.push(id);
    }
    return matches.length ? matches : undefined;
  }
  const external = hosts.filter(
    (entry) => !cancellation?.cancelled && capabilityKey(entry.capability) === capabilityKey(dependency.capability) && entry.isReady(),
  );
  const matches = capabilitySelections(dependency.capability, membership);
  if (external.length + matches.length !== 1) return undefined;
  return external.length === 1 ? [] : matches;
}

function prepareEdges(entry: PreparedEntry, membership: Memberships, hosts: readonly HostCapability[], cancellation?: Cancellation) {
  const { selection } = entry;
  if (!selection.eligible) return;
  const required = new Set<string>();
  for (const dependency of [...selection.definition.dependencies, ...(selection.extension?.dependencies ?? [])]) {
    const resolved = targets(dependency, membership, hosts, cancellation);
    if (!dependency.required) {
      entry.optionalMissing ||= resolved === undefined;
      continue;
    }
    if (!resolved) entry.block = "dependency-missing";
    else for (const id of resolved) required.add(id);
  }
  entry.required = [...required];
}

interface PreparedEntry extends Membership {
  required: readonly string[];
  block?: DependencyBlock;
  optionalMissing: boolean;
}

export function prepareMembership(selections: readonly Selection[], hosts: readonly HostCapability[], cancellation?: Cancellation): Memberships {
  const membership = new Map<string, PreparedEntry>();
  // Wire and local plans both require unique installations and definition extension IDs.
  for (const selection of selections) membership.set(selection.id, { selection, required: [], optionalMissing: false });
  for (const entry of membership.values()) prepareEdges(entry, membership, hosts, cancellation);
  analyzeDependencies(membership);
  return membership;
}
