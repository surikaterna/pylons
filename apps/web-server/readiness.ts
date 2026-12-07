import type { Cancellation } from "@pylons/contracts";
import type { Tenant } from "../shared/domain.js";
import type { DemoHost } from "../shared/host.js";

type Discovery = ReturnType<DemoHost["beginWebDiscovery"]>;
type Admit = NonNullable<Awaited<Discovery["completed"]>["admit"]>;
type Readiness =
  | { readonly kind: "pending"; readonly current: Discovery["current"]; readonly completed: Promise<Cancellation | undefined> }
  | { readonly kind: "ready"; readonly admit: Admit };

const hosts = new WeakMap<DemoHost, Map<Tenant, Readiness>>();

export async function readyPlan(host: DemoHost, scope: Tenant): Promise<Cancellation | undefined> {
  const scopes = hosts.get(host) ?? new Map<Tenant, Readiness>();
  hosts.set(host, scopes);
  const incumbent = scopes.get(scope);
  if (incumbent?.kind === "ready") {
    const plan = incumbent.admit();
    if (plan === "pending") return undefined;
    if (plan) return plan;
  }
  if (incumbent?.kind === "pending" && incumbent.current()) return incumbent.completed;

  const discovery = host.beginWebDiscovery(scope);
  const pending: Readiness = {
    kind: "pending",
    current: discovery.current,
    completed: completeStartup(host, scope, discovery).then((ready) => {
      if (scopes.get(scope) !== pending) return undefined;
      if (ready && !ready.plan.cancelled && discovery.current()) {
        scopes.set(scope, { kind: "ready", admit: ready.admit });
        return ready.plan;
      }
      scopes.delete(scope);
      return undefined;
    }),
  };
  scopes.set(scope, pending);
  return pending.completed;
}

async function completeStartup(host: DemoHost, scope: Tenant, discovery: Discovery) {
  try {
    const receipt = await discovery.completed;
    const { result, metadata, catalog } = receipt.response();
    if (!result.success || catalog.length !== metadata.length || !catalog.every((ok) => ok)) return undefined;
    const { admit } = receipt;
    const plan = admit?.();
    if (!admit || !plan || plan === "pending" || plan.cancelled || !receipt.current()) return undefined;
    return (await host.startup(scope)).success ? { plan, admit } : undefined;
  } catch {
    return undefined;
  }
}
