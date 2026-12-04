import type { Capability, Generation, Provider, ProviderRegistrar } from "@pylons/contracts";
import { capabilityKey } from "./compatibility.js";
import type { Observation } from "./observation.js";

export class ProvisionalProviders implements ProviderRegistrar {
  readonly #providers = new Map<string, { readonly capability: Capability; readonly provider: Provider; visible: boolean }>();
  #closed = false;
  #published = false;

  readonly #declared: readonly Capability[];
  readonly #generation: () => Generation;
  readonly #observation: Observation;
  readonly #current: () => boolean;

  constructor(declared: readonly Capability[], generation: () => Generation, observation: Observation, current: () => boolean) {
    this.#declared = declared;
    this.#generation = generation;
    this.#observation = observation;
    this.#current = current;
  }

  register(capability: Capability, provider: Provider): ReturnType<ProviderRegistrar["register"]> {
    if (this.#closed || !this.#current()) return { success: false, error: { code: "closed-generation" } };
    const key = capabilityKey(capability);
    if (!this.#declared.some((value) => capabilityKey(value) === key)) return { success: false, error: { code: "undeclared-provider" } };
    if (this.#providers.has(key)) return { success: false, error: { code: "duplicate-provider" } };
    this.#providers.set(key, { capability, provider, visible: false });
    return { success: true, data: { dispose: () => this.#remove(key) } };
  }

  #remove(key: string): void {
    const entry = this.#providers.get(key);
    this.#providers.delete(key);
    if (entry?.visible) {
      this.#observation.emit({
        event: { kind: "provider-changed", generation: this.#generation(), capability: entry.capability, ready: false },
        terminal: true,
      });
    }
  }

  complete(): boolean {
    return this.#declared.every((capability) => this.#providers.has(capabilityKey(capability)));
  }
  get(capability: Capability): Provider | undefined {
    return this.#published && !this.#closed && this.#current() ? this.#providers.get(capabilityKey(capability))?.provider : undefined;
  }

  publish(): void {
    if (this.#closed || this.#published || !this.#current()) return;
    this.#published = true;
    for (const [key, entry] of this.#providers) {
      if (this.#closed || !this.#current()) break;
      this.#observation.emit({
        event: { kind: "provider-changed", generation: this.#generation(), capability: entry.capability, ready: true },
        current: () => this.#current() && this.#providers.get(key) === entry,
        publishing: () => {
          entry.visible = true;
        },
      });
    }
  }

  close(): void {
    this.#closed = true;
    for (const key of [...this.#providers.keys()]) this.#remove(key);
    this.#published = false;
  }
}
