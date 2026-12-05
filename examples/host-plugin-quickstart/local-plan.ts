import {
  type AdmissionPolicy,
  type DefinitionRef,
  type Installation,
  type PlanSource,
  type PluginDefinition,
  parsePluginPackage,
  parseResolvedPlan,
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

export function localPlan(definitions: readonly PluginDefinition[], approvals: readonly Approval[], context: VerifiedContext, revision: string): ResolvedPlan {
  if (new Set(approvals.map(({ definition }) => definition.pluginId)).size !== approvals.length) throw new Error("Duplicate operator approval");
  const parsed = parseResolvedPlan({
    schemaVersion: 3,
    inventory: {
      schemaVersion: 3,
      revision,
      installations: definitions.map((definition) => installation(definition, approvals)),
    },
    definitions,
    configs: definitions.map(({ identity }) => ({ schemaVersion: 2, revision, definition: identityRef(identity), values: {} })),
    provenance: { sourceId: "local-catalog", revision, authorizationId: context.authorizationId },
  });
  if (!parsed.success) throw new Error("Pylons refresh failed: invalid-plan");
  return parsed.data;
}

function installation(definition: PluginDefinition, approvals: readonly Approval[]): Installation {
  const approval = approvals.find((entry) => sameDefinition(entry.definition, definition.identity));
  const operatorBindings = approval?.bindings ?? [];
  const selectedExtensions = operatorBindings.map(({ extensionId }) => extensionId);
  return {
    definition: identityRef(definition.identity),
    enabled: true,
    selectedExtensions,
    operatorBindings,
  };
}

function identityRef({ pluginId, definitionVersion }: DefinitionRef): DefinitionRef {
  return { pluginId, definitionVersion };
}

export function localSource(plan: () => ResolvedPlan | undefined, context: VerifiedContext): PlanSource {
  return {
    async read(actual, cancellation) {
      if (cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
      if (!matchesContext(actual, context)) return { success: false, error: { code: "unauthorized" } };
      const candidate = plan();
      return candidate ? { success: true, data: candidate } : { success: false, error: { code: "unavailable" } };
    },
  };
}

export function localPolicy(approvals: readonly Approval[], context: VerifiedContext): AdmissionPolicy {
  return {
    async evaluate(request) {
      if (!matchesContext(request.context, context) || request.host !== "browser") return { kind: "deny", code: "unauthorized" };
      const approval = approvals.find((entry) => sameDefinition(entry.definition, request.definition.identity));
      const binding = request.binding;
      // Approval applies only to the exact executable binding selected by the plan.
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
