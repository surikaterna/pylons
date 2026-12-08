import type { Capability, Provider } from "@pylons/contracts";
import { capabilityKey } from "./compatibility.js";
import type { Generation } from "./generation.js";
import { capabilitySelections, type Memberships } from "./selectionplan.js";
import type { HostCapability } from "./types.js";

export interface DispatchTarget {
  readonly owner: HostCapability | Generation;
  readonly provider: Provider;
}

// One synchronous decision: each top-level descent has its own memo, but
// validation still fences every exact generation observed by earlier roots.
export class Readiness {
  readonly #observed = new Set<Generation>();

  constructor(
    private readonly membership: Memberships,
    private readonly generations: ReadonlyMap<string, Generation>,
    private readonly hosts: readonly HostCapability[],
    private readonly current: () => boolean,
  ) {}

  valid(): boolean {
    if (!this.current()) return false;
    for (const generation of this.#observed) if (!generation.locallyReady()) return false;
    return true;
  }

  generation(generation: Generation, memo = new Map<Generation, boolean>()): boolean {
    if (!this.current() || !generation.locallyReady()) return false;
    const visited = memo.get(generation);
    if (visited !== undefined) return visited;
    // An in-progress visit cannot satisfy a cycle. A failed descent aborts the root.
    memo.set(generation, false);
    if (!this.required(generation, memo) || !generation.locallyReady()) return false;
    memo.set(generation, true);
    this.#observed.add(generation);
    return true;
  }

  required(generation: Generation, memo = new Map<Generation, boolean>()): boolean {
    const entry = this.membership.get(generation.selection.id);
    if (!this.current() || entry?.block) return false;
    for (const required of entry?.required ?? []) {
      const dependency = this.generations.get(required);
      if (!dependency || !this.generation(dependency, memo)) return false;
    }
    for (const edge of [...generation.selection.definition.dependencies, ...(generation.selection.extension?.dependencies ?? [])]) {
      if (edge.required && edge.kind === "capability" && !this.target(edge.capability, undefined, memo)) return false;
    }
    return true;
  }

  host(capability: Capability): HostCapability | false | undefined {
    if (!this.current()) return false;
    let host: HostCapability | undefined;
    const key = capabilityKey(capability);
    for (const entry of this.hosts) {
      if (capabilityKey(entry.capability) !== key) continue;
      const ready = entry.isReady();
      if (!this.current()) return false;
      if (!ready) continue;
      if (host) return false;
      host = entry;
    }
    return host;
  }

  target(capability: Capability, expected?: DispatchTarget, memo = new Map<Generation, boolean>()): DispatchTarget | undefined {
    if (!this.current()) return undefined;
    const [selected, extra] = capabilitySelections(capability, this.membership);
    if (extra !== undefined) return undefined;
    const generation = selected === undefined ? undefined : this.generations.get(selected);
    if (selected !== undefined && (!generation || (expected && expected.owner !== generation))) return undefined;
    const plugin = generation && this.generation(generation, memo) ? generation.providers.get(capability) : undefined;
    if (generation && !plugin) return undefined;
    const host = this.host(capability);
    if (host === false || (host && generation)) return undefined;
    const owner = generation ?? host;
    const provider = generation ? generation.providers.get(capability) : host?.provider;
    if (!owner || !provider || !this.current()) return undefined;
    if (generation && plugin !== provider) return undefined;
    if (!expected) return { owner, provider };
    return expected.owner === owner && expected.provider === provider ? expected : undefined;
  }
}
