import type { InvocationContext } from "@pylons/contracts";
import type { InvocationAuthority } from "@pylons/core";
import { reference, type Tenant, tenant } from "./domain.js";
import { Signal } from "./lifetime.js";

export interface Credential {
  readonly tenant: Tenant;
  readonly subject: string;
  readonly reference: string;
}
export function authenticate(token: unknown): Credential | undefined {
  if (typeof token !== "string" || !/^[ab]-(alice|bob)$/.test(token)) return undefined;
  const scope = token.slice(0, 1);
  if (!tenant(scope)) return undefined;
  const subject = token;
  return Object.freeze({ tenant: scope, subject, reference: `credential:${subject}` });
}
export class SecurityPolicy {
  private initialized = false;
  private sequence = 0;
  private readonly withdrawn = new Set<Tenant>();
  private readonly referenceDenied = new Set<string>();
  get ready(): boolean {
    return this.initialized;
  }
  initialize(success: boolean): boolean {
    this.initialized = success && authenticate("a-alice") !== undefined && authenticate("b-bob") !== undefined;
    return this.initialized;
  }
  revoke(route: Tenant): void {
    this.withdrawn.add(route);
  }
  permits(route: Tenant): boolean {
    return !this.withdrawn.has(route);
  }
  denyReference(credential: Credential): void {
    this.referenceDenied.add(credential.reference);
  }
  forTenant(route: Tenant, authorizationId: string): InvocationAuthority {
    return {
      authorize: async ({ verifiedContext, invocation, capability }) => {
        const credential = authenticate(invocation.principal.subjectId);
        const allowed =
          this.initialized &&
          this.permits(route) &&
          verifiedContext.authorizationId === authorizationId &&
          credential?.tenant === route &&
          credential.reference === invocation.credential.reference &&
          invocation.transaction.id.startsWith("call-") &&
          (capability.capabilityId !== reference.capabilityId || !this.referenceDenied.has(credential.reference));
        return allowed ? { kind: "allow" } : { kind: "deny" };
      },
    };
  }
  request(credential: Credential, cancellation = new Signal()): InvocationContext {
    return Object.freeze({
      principal: { subjectId: credential.subject },
      credential: { reference: credential.reference },
      transaction: { id: `call-${++this.sequence}` },
      cancellation,
    });
  }
}
