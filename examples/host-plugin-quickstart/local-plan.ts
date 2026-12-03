import {
  type AdmissionPolicy,
  type DefinitionRef,
  type PlanSource,
  type PluginDefinition,
  parsePluginPackage,
  type ResolvedPlan,
  type VerifiedContext,
} from "@pylons/contracts";
import { matchesContext } from "./fixture-context.js";
import type { Approval } from "./operator-catalog.js";
import { sameDefinition } from "./title-contract.js";

export function parseCatalog(packages: readonly unknown[]): PluginDefinition[] {
  return packages.map((raw, index) => {
    const parsed = parsePluginPackage(raw);
    if (!parsed.success) throw new Error(`Invalid plugin package at catalog entry ${index + 1}: ${parsed.error.code}`);
    return parsed.data;
  });
}

export function localPlan(definitions: readonly PluginDefinition[], approvals: readonly Approval[], context: VerifiedContext, expiresAt: number): ResolvedPlan {
  const { scope, authorizationId } = context;
  const revision = "local-title-editor-1";
  const approved = (definition: DefinitionRef) => approvals.find((entry) => sameDefinition(entry.definition, definition));
  if (new Set(approvals.map(({ definition }) => definition.pluginId)).size !== approvals.length) throw new Error("Duplicate operator approval");
  return {
    schemaVersion: 1,
    inventory: {
      schemaVersion: 1,
      scope,
      revision,
      validity: { freshUntil: expiresAt, authorizedUntil: expiresAt },
      installations: definitions.map(({ identity }) => {
        const operatorBindings = approved(identity)?.bindings ?? [];
        return { definition: identityRef(identity), enabled: true, selectedExtensions: operatorBindings.map((b) => b.extensionId), operatorBindings };
      }),
    },
    definitions,
    configs: definitions.map(({ identity }) => ({ schemaVersion: 1, scope, revision, definition: identityRef(identity), values: {} })),
    provenance: { sourceId: "local-catalog", revision, authorizationId },
  };
}

function identityRef({ pluginId, definitionVersion }: DefinitionRef): DefinitionRef {
  return { pluginId, definitionVersion };
}

export function localSource(plan: ResolvedPlan, context: VerifiedContext): PlanSource {
  return {
    async read(actual, cancellation) {
      if (cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
      if (!matchesContext(actual, context)) return { success: false, error: { code: "unauthorized" } };
      return { success: true, data: plan };
    },
  };
}

export function localPolicy(approvals: readonly Approval[], context: VerifiedContext): AdmissionPolicy {
  return {
    async evaluate(request) {
      if (!matchesContext(request.context, context) || request.host !== "browser") return { kind: "deny", code: "unauthorized" };
      const approval = approvals.find((entry) => sameDefinition(entry.definition, request.definition.identity));
      const binding = request.binding;
      // The local source puts the same operator values into the plan, which core reparses.
      const allowed = approval && (binding ? approval.bindings.some((entry) => sameBinding(entry, binding)) : approval.bindings.length === 0);
      return allowed ? { kind: "allow" } : { kind: "deny", code: "untrusted" };
    },
  };
}

export function sameBinding(left: Approval["bindings"][number], right: Approval["bindings"][number]): boolean {
  return (
    left.extensionId === right.extensionId &&
    left.artifactKey === right.artifactKey &&
    left.artifactVersion === right.artifactVersion &&
    left.locator === right.locator &&
    left.loaderId === right.loaderId &&
    left.integrity.algorithm === right.integrity.algorithm &&
    left.integrity.digest === right.integrity.digest
  );
}
