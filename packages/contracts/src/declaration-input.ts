import type { JsonValue } from "./json.js";
import type { ParseFailure, Result, ValidationIssue } from "./parsing.js";
import { snapshotJson } from "./snapshot.js";

export type DeclarationField =
  | "schemaVersion"
  | "identity"
  | "pluginId"
  | "name"
  | "version"
  | "pylons"
  | "displayName"
  | "definitionVersion"
  | "contributions"
  | "id"
  | "kind"
  | "required"
  | "metadata"
  | "provider"
  | "capabilityId"
  | "contractVersion"
  | "extensions"
  | "artifactKey"
  | "hosts"
  | "hostContractVersion"
  | "provides"
  | "activation"
  | "dependencies"
  | "configurationSchema"
  | "definition"
  | "capability"
  | "revision"
  | "validity"
  | "freshUntil"
  | "authorizedUntil"
  | "installations"
  | "selectedExtensions"
  | "enabled"
  | "operatorBindings"
  | "extensionId"
  | "artifactVersion"
  | "locator"
  | "integrity"
  | "algorithm"
  | "digest"
  | "loaderId"
  | "values"
  | "inventory"
  | "definitions"
  | "configs"
  | "provenance"
  | "sourceId"
  | "authorizationId";
export type DeclarationPath = readonly (DeclarationField | number)[];
export type JsonRecord = { readonly [key: string]: JsonValue };
type FieldValue = JsonValue | undefined;

class DeclarationRejection {
  constructor(readonly issue: ValidationIssue) {}
}

export function reject(path: DeclarationPath, category: ValidationIssue["category"] = "syntax"): never {
  // Only constructor field names and snapshot array indexes enter paths.
  throw new DeclarationRejection(Object.freeze({ path: Object.freeze(path.slice(0, 8)), category }));
}

function isArray(value: FieldValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

export function record(value: FieldValue, path: DeclarationPath, fields?: readonly DeclarationField[]): JsonRecord {
  if (typeof value !== "object" || value === null || isArray(value)) reject(path);
  if (fields && Object.keys(value).some((key) => !fields.some((field) => field === key))) reject(path);
  return value;
}

export function own(value: JsonRecord, key: DeclarationField): FieldValue {
  return Object.hasOwn(value, key) ? value[key] : undefined;
}

export function readPlanVersion(input: JsonRecord, path: DeclarationPath): 2 {
  const version = own(input, "schemaVersion");
  if (version !== 2) reject([...path, "schemaVersion"]);
  return version;
}

export function text(value: FieldValue, path: DeclarationPath, valid: (text: string) => boolean): string {
  if (typeof value !== "string" || !valid(value)) reject(path);
  return value;
}

export function requiredJson(value: FieldValue, path: DeclarationPath): JsonValue {
  if (value === undefined) reject(path);
  return value;
}

export function list<T>(value: FieldValue, path: DeclarationPath, read: (value: JsonValue, path: DeclarationPath) => T): readonly T[] {
  if (!isArray(value)) reject(path);
  return Object.freeze(value.map((item, index) => read(item, [...path, index])));
}

export function parseDeclaration<T>(input: unknown, read: (snapshot: JsonValue, path: DeclarationPath) => T): Result<T, ParseFailure> {
  let snapshot: JsonValue;
  try {
    snapshot = snapshotJson(input);
  } catch {
    return Object.freeze({ success: false, error: Object.freeze({ code: "invalid-json", issues: Object.freeze([]) }) });
  }
  try {
    return Object.freeze({ success: true, data: read(snapshot, []) });
  } catch (error) {
    if (!(error instanceof DeclarationRejection)) throw error;
    return Object.freeze({ success: false, error: Object.freeze({ code: "invalid-contract", issues: Object.freeze([error.issue]) }) });
  }
}
