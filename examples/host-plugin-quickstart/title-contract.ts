import type { Capability, DefinitionRef } from "@pylons/contracts";

export const titlePoint = { kind: "example:title-point", id: "title-actions", version: "1" } as const;
export const titleAction = { kind: "example:title-action", version: "2", inputLimit: 200, outputLimit: 200 } as const;

export function isTitleInput(value: unknown): value is string {
  return typeof value === "string" && value.length <= titleAction.inputLimit;
}

export function isTitleOutput(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= titleAction.outputLimit;
}

export function sameDefinition(left: DefinitionRef, right: DefinitionRef): boolean {
  return left.pluginId === right.pluginId && left.definitionVersion === right.definitionVersion;
}

export function sameCapability(left: Capability, right: Capability): boolean {
  return left.capabilityId === right.capabilityId && left.contractVersion === right.contractVersion;
}
