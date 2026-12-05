import type { Cancellation, Capability, Generation, Provider, ProviderRegistrar, RegistrationFailure } from "@pylons/contracts";
import { capabilityKey } from "./compatibility.js";
import type { Observation } from "./observation.js";

interface Entry {
  readonly capability: Capability;
  readonly provider: Provider;
  visible: boolean;
}

class ActivationProviders implements ProviderRegistrar {
  readonly #register: ProviderRegistrar["register"];

  constructor(register: ProviderRegistrar["register"]) {
    this.#register = register;
  }

  register(capability: Capability, provider: Provider): ReturnType<ProviderRegistrar["register"]> {
    return this.#register(capability, provider);
  }
}

export class ProvisionalProviders {
  readonly #providers = new Map<string, Entry>();
  #closed = false;
  #sealed = false;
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

  activationPort(cancellation: Cancellation): ProviderRegistrar {
    return new ActivationProviders((capability, provider) => this.#register(capability, provider, cancellation));
  }

  seal(): void {
    this.#sealed = true;
  }

  #registrationFailure(cancellation: Cancellation): RegistrationFailure["code"] | undefined {
    if (this.#closed || cancellation.cancelled || !this.#current()) return "closed-generation";
    if (this.#sealed) return "activation-ended";
  }

  #register(capability: Capability, provider: Provider, cancellation: Cancellation): ReturnType<ProviderRegistrar["register"]> {
    const before = this.#registrationFailure(cancellation);
    if (before) return { success: false, error: { code: before } };
    const key = capabilityKey(capability);
    const declared = this.#declared.find((value) => capabilityKey(value) === key);
    // Reading the plugin's tuple may reenter the runtime.
    const after = this.#registrationFailure(cancellation);
    if (after) return { success: false, error: { code: after } };
    if (!declared) return { success: false, error: { code: "undeclared-provider" } };
    if (this.#providers.has(key)) return { success: false, error: { code: "duplicate-provider" } };
    const entry: Entry = { capability: declared, provider, visible: false };
    this.#providers.set(key, entry);
    return { success: true, data: { dispose: () => this.#remove(key, entry) } };
  }

  #remove(key: string, entry: Entry): void {
    if (this.#providers.get(key) !== entry) return;
    this.#providers.delete(key);
    if (entry.visible) {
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
    for (const [key, entry] of this.#providers) this.#remove(key, entry);
    this.#published = false;
  }
}
