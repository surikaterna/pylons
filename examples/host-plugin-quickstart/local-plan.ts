import {
  type AdmissionPolicy,
  type DefinitionRef,
  type Installation,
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
  const revision = "local-title-editor-1";
  if (new Set(approvals.map(({ definition }) => definition.pluginId)).size !== approvals.length) throw new Error("Duplicate operator approval");
  if (new Set(definitions.map(({ identity }) => identity.pluginId)).size !== definitions.length) throw new Error("Pylons refresh failed: invalid-plan");
  return Object.freeze({
    schemaVersion: 2,
    inventory: Object.freeze({
      schemaVersion: 2,
      revision,
      validity: Object.freeze({ freshUntil: expiresAt, authorizedUntil: expiresAt }),
      installations: Object.freeze(definitions.map((definition) => installation(definition, approvals))),
    }),
    // Definitions came from parseCatalog and are already deeply immutable.
    definitions: Object.freeze([...definitions]),
    configs: Object.freeze(
      definitions.map(({ identity }) => Object.freeze({ schemaVersion: 2, revision, definition: identityRef(identity), values: Object.freeze({}) })),
    ),
    provenance: Object.freeze({ sourceId: "local-catalog", revision, authorizationId: context.authorizationId }),
  });
}

function installation(definition: PluginDefinition, approvals: readonly Approval[]): Installation {
  const approval = approvals.find((entry) => sameDefinition(entry.definition, definition.identity));
  const operatorBindings = (approval?.bindings ?? []).map((binding) => Object.freeze({ ...binding, integrity: Object.freeze({ ...binding.integrity }) }));
  const selectedExtensions = operatorBindings.map(({ extensionId }) => extensionId);
  if (new Set(selectedExtensions).size !== selectedExtensions.length) throw new Error("Pylons refresh failed: invalid-plan");
  for (const binding of operatorBindings) {
    if (!definition.extensions.some(({ id, artifactKey }) => id === binding.extensionId && artifactKey === binding.artifactKey))
      throw new Error("Pylons refresh failed: invalid-plan");
  }
  return Object.freeze({
    definition: identityRef(definition.identity),
    enabled: true,
    selectedExtensions: Object.freeze(selectedExtensions),
    operatorBindings: Object.freeze(operatorBindings),
  });
}

function identityRef({ pluginId, definitionVersion }: DefinitionRef): DefinitionRef {
  return Object.freeze({ pluginId, definitionVersion });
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
