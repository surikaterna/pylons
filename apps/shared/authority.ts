import type { Capability } from "@pylons/contracts";
import { reference, type Tenant } from "./domain.js";
import { Signal } from "./lifetime.js";

export interface Credential {
  readonly tenant: Tenant;
}

const credentials = new Map<string, Credential>();
for (const [token, tenant] of [
  ["a-alice", "a"],
  ["a-bob", "a"],
  ["b-alice", "b"],
  ["b-bob", "b"],
] satisfies [string, Tenant][]) {
  credentials.set(token, Object.freeze({ tenant }));
}

export function authenticate(token: unknown): Credential | undefined {
  return typeof token === "string" ? credentials.get(token) : undefined;
}

export class SecurityPolicy {
  private initialized = false;
  private readonly withdrawn = new Set<Tenant>();
  private readonly referenceDenied = new Set<Credential>();
  private readonly active = new Map<Signal, () => boolean>();
  get ready(): boolean {
    return this.initialized;
  }
  initialize(success: boolean): boolean {
    this.initialized = success && authenticate("a-alice") !== undefined && authenticate("b-bob") !== undefined;
    this.fenceCalls();
    return this.initialized;
  }
  revoke(route: Tenant): void {
    this.withdrawn.add(route);
    this.fenceCalls();
  }
  permits(route: Tenant): boolean {
    return !this.withdrawn.has(route);
  }
  denyReference(credential: Credential): void {
    this.referenceDenied.add(credential);
    this.fenceCalls();
  }
  private allows(route: Tenant, credential: Credential, capability: Capability): boolean {
    return (
      this.initialized &&
      this.permits(route) &&
      credential.tenant === route &&
      (capability.capabilityId !== reference.capabilityId || !this.referenceDenied.has(credential))
    );
  }
  async run<T>(
    route: Tenant,
    credential: Credential,
    required: readonly Capability[],
    denied: T,
    operate: (guard: { cancellation: Signal }) => Promise<T>,
  ): Promise<T> {
    const allowed = () => required.every((capability) => this.allows(route, credential, capability));
    if (!allowed()) return denied;
    const cancellation = new Signal();
    this.active.set(cancellation, allowed);
    try {
      const result = await operate({ cancellation });
      return cancellation.cancelled ? denied : result;
    } finally {
      this.active.delete(cancellation);
    }
  }
  private fenceCalls(): void {
    // Core can yield before entering the provider; cancel at the policy change, not just at result delivery.
    for (const [signal, allowed] of this.active) if (!allowed()) signal.cancel();
  }
}
