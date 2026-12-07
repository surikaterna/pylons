import type { Capability, Provider } from "@pylons/contracts";
import { capabilityKey } from "./compatibility.js";
import type { Generation } from "./generation.js";
import { capabilitySelections, type Memberships } from "./selectionplan.js";
import type { HostCapability } from "./types.js";

export interface DispatchTarget {
  readonly owner: HostCapability | Generation;
  readonly provider: Provider;
}

// One synchronous decision. Reuse completed generation descent, never a live edge lookup.
export class Readiness {
  readonly #active = new Set<Generation>();
  readonly #succeeded = new Set<Generation>();

  constructor(
    private readonly membership: Memberships,
    private readonly generations: ReadonlyMap<string, Generation>,
    private readonly hosts: readonly HostCapability[],
    private readonly current: () => boolean,
  ) {}

  valid(): boolean {
    if (!this.current()) return false;
    for (const generation of this.#succeeded) if (!generation.locallyReady()) return false;
    return true;
  }

  generation(generation: Generation): boolean {
    if (!this.current() || !generation.locallyReady() || this.#active.has(generation)) return false;
    if (this.#succeeded.has(generation)) return true;
    this.#active.add(generation);
    try {
      if (!this.required(generation) || !generation.locallyReady()) return false;
      this.#succeeded.add(generation);
      return true;
    } finally {
      this.#active.delete(generation);
    }
  }

  required(generation: Generation): boolean {
    const entry = this.membership.get(generation.selection.id);
    if (!this.current() || entry?.block) return false;
    for (const required of entry?.required ?? []) {
      const dependency = this.generations.get(required);
      if (!dependency || !this.generation(dependency)) return false;
    }
    for (const edge of [...generation.selection.definition.dependencies, ...(generation.selection.extension?.dependencies ?? [])]) {
      if (edge.required && edge.kind === "capability" && !this.target(edge.capability)) return false;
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

  target(capability: Capability, expected?: DispatchTarget): DispatchTarget | undefined {
    if (!this.current()) return undefined;
    const [selected, extra] = capabilitySelections(capability, this.membership);
    if (extra !== undefined) return undefined;
    const generation = selected === undefined ? undefined : this.generations.get(selected);
    if (selected !== undefined && (!generation || (expected && expected.owner !== generation))) return undefined;
    const plugin = generation && this.generation(generation) ? generation.providers.get(capability) : undefined;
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
