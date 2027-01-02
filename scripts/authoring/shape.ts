import * as ts from "typescript";
import { fail } from "./source.js";

type Shape = "string" | "number" | "boolean" | "null" | { fields: [string, Shape][] };

function unsupported(node: ts.Node): never {
  return fail(node, "use string, number, boolean, null or a nonempty plain object with required fields; annotate literal results with a supported type");
}

function fields(checker: ts.TypeChecker, type: ts.Type, node: ts.Node) {
  if (
    type.flags !== ts.TypeFlags.Object ||
    type.isClassOrInterface() ||
    !type.symbol ||
    !(type.symbol.flags & (ts.SymbolFlags.ObjectLiteral | ts.SymbolFlags.TypeLiteral)) ||
    type.getCallSignatures().length ||
    type.getConstructSignatures().length ||
    checker.getIndexInfosOfType(type).length
  )
    unsupported(node);
  const properties = type.getProperties();
  if (!properties.length || properties.length > 32) fail(node, "use 1 to 32 required fields per object");
  return properties;
}

function lower(checker: ts.TypeChecker, root: ts.Type, at: ts.Node) {
  let remaining = 64;
  function visit(type: ts.Type, node: ts.Node, depth: number): Shape {
    if (--remaining < 0 || depth > 6) fail(node, "simplify to at most 64 shape nodes and six object levels");
    if (type.flags === ts.TypeFlags.String) return "string";
    if (type.flags === ts.TypeFlags.Number) return "number";
    if (type.flags === ts.TypeFlags.Null) return "null";
    if (type.flags & ts.TypeFlags.Boolean) return "boolean";
    const entries: [string, Shape][] = [];
    for (const property of fields(checker, type, node)) {
      const declaration = property.valueDeclaration ?? property.declarations?.[0];
      if (!declaration || !(property.flags & ts.SymbolFlags.Property) || property.flags & ts.SymbolFlags.Optional) unsupported(node);
      const name = ts.getNameOfDeclaration(declaration);
      if (!name || ts.isComputedPropertyName(name) || property.name.length > 64) fail(node, "use direct field names up to 64 characters");
      const location = declaration.getSourceFile() === at.getSourceFile() ? declaration : node;
      entries.push([property.name, visit(checker.getTypeOfSymbolAtLocation(property, declaration), location, depth + 1)]);
    }
    return { fields: entries };
  }
  return visit(root, at, 0);
}

export function signature(checker: ts.TypeChecker, file: ts.SourceFile) {
  const fn = file.statements[0];
  if (!fn || !ts.isFunctionDeclaration(fn)) unsupported(file);
  const signature = checker.getSignatureFromDeclaration(fn);
  if (!signature) unsupported(fn);
  const result = checker.getAwaitedType(signature.getReturnType());
  if (!result) unsupported(fn);
  const parameter = fn.parameters[0];
  const input = parameter ? lower(checker, checker.getTypeAtLocation(parameter), parameter) : "null";
  return { input, result: lower(checker, result, fn.type ?? fn), argument: parameter ? "input" : "" };
}

function predicate(shape: Shape, path: string, prefix: string, helpers: string[], modifier: "" | "readonly "): { type: string; check: string } {
  if (shape === "null") return { type: shape, check: `${path} === null` };
  if (typeof shape === "string") {
    const finite = shape === "number" ? ` && Number.isFinite(${path})` : "";
    return { type: shape, check: `typeof ${path} === "${shape}"${finite}` };
  }
  const types = [];
  const checks = ["plain(value)", `Object.keys(value).length === ${shape.fields.length}`];
  for (const [name, field] of shape.fields) {
    const key = JSON.stringify(name);
    const child = predicate(field, `value[${key}]`, prefix, helpers, modifier);
    types.push(`${modifier}${key}: ${child.type}`);
    checks.push(`Object.hasOwn(value, ${key}) && ${child.check}`);
  }
  const type = `{ ${types.join("; ")} }`;
  const name = `${prefix}Object${helpers.length}`;
  helpers.push(`function ${name}(value: unknown): value is ${type} {\n  return ${checks.join(" &&\n    ")};\n}`);
  return { type, check: `${name}(${path})` };
}

function guard(name: string, shape: Shape, modifier: "" | "readonly " = "") {
  const helpers: string[] = [];
  const { type, check } = predicate(shape, "value", name, helpers, modifier);
  helpers.push(`function ${name}(value: unknown): value is ${type} {\n  return ${check};\n}`);
  return { type, source: helpers.join("\n\n") };
}

const plain = `function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}`;

export function guards(input: Shape, result: Shape) {
  const functions = [guard("validInput", input).source, guard("validResult", result).source];
  if (typeof input === "object" || typeof result === "object") functions.unshift(plain);
  return functions.join("\n\n");
}

export function clientShape({ input, result }: ReturnType<typeof signature>) {
  const output = guard("validResult", result, "readonly ");
  const validator = typeof result === "object" ? `${plain}\n\n${output.source}` : output.source;
  return { input: guard("validInput", input).type, output: output.type, validator };
}
