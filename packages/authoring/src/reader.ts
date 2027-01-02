import { basename, dirname, join, resolve } from "node:path";
import * as ts from "typescript";
import { check, fail, helperModule, source } from "./source.js";

type Imports = { entry: string; helpers: Set<string>; handlers: Map<string, ts.SourceFile> };

function implementation(entry: string, name: string) {
  const file = source(join(dirname(entry), `${name}.ts`));
  const fn = file.statements[0];
  if (!fn || file.statements.length !== 1 || !ts.isFunctionDeclaration(fn) || fn.name?.text !== name || !fn.body || fn.asteriskToken) {
    fail(fn ?? file, `put one named async function ${name} in ${name}.ts without imports`);
  }
  const modifiers = fn.modifiers?.map((item) => item.kind);
  if (modifiers?.length !== 2 || !modifiers.includes(ts.SyntaxKind.ExportKeyword) || !modifiers.includes(ts.SyntaxKind.AsyncKeyword)) {
    fail(fn, `use export async function ${name}`);
  }
  const input = fn.parameters[0];
  if (
    fn.typeParameters ||
    fn.parameters.length > 1 ||
    input?.dotDotDotToken ||
    input?.initializer ||
    input?.questionToken ||
    (input && ts.isIdentifier(input.name) && input.name.text === "this")
  ) {
    fail(fn, "accept zero or one required input without generics");
  }
  return file;
}

function addImport(imports: Imports, node: ts.ImportDeclaration) {
  const clause = node.importClause;
  const path = node.moduleSpecifier;
  const names = clause?.namedBindings;
  if (!names || !ts.isNamedImports(names) || clause.name || clause.isTypeOnly || node.attributes || node.modifiers || !ts.isStringLiteral(path)) {
    fail(node, "use named value imports without attributes");
  }
  if (!names.elements.length || path.getText().slice(1, -1) !== path.text) fail(node, "use canonical imports");
  for (const specifier of names.elements) {
    const name = specifier.name.text;
    if (specifier.propertyName || specifier.isTypeOnly || imports.helpers.has(name) || imports.handlers.has(name)) {
      fail(specifier, "import each name once without aliases");
    }
    if (name === "definePlugin" || name === "defineService") {
      if (path.text !== helperModule) fail(path, `import ${name} from ${helperModule}`);
      imports.helpers.add(name);
      continue;
    }
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(name) || path.text !== `./${name}.ts` || basename(imports.entry) === `${name}.ts`) {
      fail(path, `use a named handler in its own sibling module ./${name}.ts`);
    }
    if (imports.handlers.size >= 32) fail(node, "use at most 32 handlers");
    imports.handlers.set(name, implementation(imports.entry, name));
  }
}

function entryPoint(file: ts.SourceFile, imports: Imports) {
  const statements = [...file.statements];
  const last = statements.pop();
  for (const node of statements) {
    if (!ts.isImportDeclaration(node)) fail(node, "keep only imports before export const plugin");
    addImport(imports, node);
  }
  if (!last || !ts.isVariableStatement(last) || last.modifiers?.length !== 1 || last.modifiers[0]?.kind !== ts.SyntaxKind.ExportKeyword) {
    fail(last ?? file, "end with export const plugin = definePlugin({...})");
  }
  const list = last.declarationList;
  const item = list.declarations[0];
  if (
    !(list.flags & ts.NodeFlags.Const) ||
    !item ||
    list.declarations.length !== 1 ||
    item.name.getText() !== "plugin" ||
    item.type ||
    item.exclamationToken ||
    !item.initializer
  ) {
    fail(last, "use one unannotated export const plugin = definePlugin({...})");
  }
  return item.initializer;
}

function fields(node: ts.Expression, imports: Imports, helper: string, allowed: string[]) {
  const message = `call imported ${helper} directly with one object`;
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.questionDotToken || node.typeArguments || node.arguments.length !== 1) {
    fail(node, message);
  }
  const argument = node.arguments[0];
  if (node.expression.text !== helper || !imports.helpers.has(helper) || !argument || !ts.isObjectLiteralExpression(argument)) fail(node, message);
  return identified(argument, allowed);
}

function assignments(node: ts.Expression, allowed?: string[]) {
  if (!ts.isObjectLiteralExpression(node)) fail(node, "inline a plain object");
  const values = new Map<string, ts.Expression>();
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) fail(property, "use plain field: value assignments");
    const key = property.name.text;
    if (!allowed && !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key)) fail(property.name, "use short ASCII metadata field names starting with a letter");
    if (allowed && !allowed.includes(key)) fail(property, `use only ${allowed.join(", ")}`);
    if (values.has(key)) fail(property, `remove duplicate ${key}`);
    values.set(key, property.initializer);
  }
  return values;
}

function identified(node: ts.Expression, allowed: string[]) {
  const values = assignments(node, allowed);
  const get = (key: string) => values.get(key) ?? fail(node, `add ${key}`);
  const id = text(get("id"));
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(id)) fail(get("id"), "use a letter followed by up to 63 letters, digits, underscores or hyphens");
  return { get, id, startup: values.get("startup") };
}

function metadata(node: ts.Expression) {
  const values = assignments(node);
  if (values.size > 32) fail(node, "inline at most 32 metadata fields");
  return Object.fromEntries(
    Array.from(values, ([key, value]) => {
      const literal = text(value);
      if (/[\p{Cf}\p{Zl}\p{Zp}]/u.test(literal)) fail(value, "use printable metadata");
      return [key, literal] as const;
    }),
  );
}

function contribution(node: ts.Expression, ids: Set<string>) {
  const { get, id } = identified(node, ["id", "kind", "required", "requires", "metadata"]);
  if (ids.has(id)) fail(get("id"), `remove duplicate ID ${id}`);
  ids.add(id);
  const kind = text(get("kind"));
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*:[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(kind)) fail(get("kind"), "use namespace:name");
  const required = get("required");
  if (required.kind !== ts.SyntaxKind.TrueKeyword && required.kind !== ts.SyntaxKind.FalseKeyword) fail(required, "use true or false");
  const requires = get("requires");
  if (!ts.isArrayLiteralExpression(requires) || requires.elements.length !== 1) fail(requires, "inline exactly one local demand service ID");
  const reference = requires.elements[0] ?? fail(requires, "add a service ID");
  return { id, kind, required: required.kind === ts.SyntaxKind.TrueKeyword, reference, serviceId: text(reference), data: metadata(get("metadata")) };
}

function text(node: ts.Expression) {
  if (!ts.isStringLiteral(node) || !node.text.trim() || node.text.length > 256 || /[\p{Cc}\p{Cs}]/u.test(node.text)) {
    fail(node, "use a nonblank string literal of at most 256 printable characters");
  }
  return node.text;
}

function service(node: ts.Expression, imports: Imports, ids: Set<string>) {
  const { get, id, startup } = fields(node, imports, "defineService", ["id", "handler", "startup"]);
  if (ids.has(id)) fail(node, `remove duplicate ID ${id}`);
  ids.add(id);
  if (startup && startup.kind !== ts.SyntaxKind.TrueKeyword) fail(startup, "use startup: true or omit startup");
  const handler = get("handler");
  if (!ts.isIdentifier(handler) || !imports.handlers.delete(handler.text)) fail(handler, "use a distinct named handler import for each service");
  return { id, startup: Boolean(startup), handler: { module: `./${handler.text}.ts`, exportName: handler.text } };
}

export function readPlugin(entryPath: string) {
  const entry = resolve(entryPath);
  const file = source(entry);
  const imports: Imports = { entry, helpers: new Set(), handlers: new Map() };
  const node = entryPoint(file, imports);
  const handlers = new Map(imports.handlers);
  const plugin = fields(node, imports, "definePlugin", ["id", "name", "version", "services", "contributions"]);
  const identity = { pluginId: plugin.id, name: text(plugin.get("name")), definitionVersion: text(plugin.get("version")) };
  if (!/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(identity.definitionVersion)) {
    fail(plugin.get("version"), "use major.minor.patch with up to nine digits per component and no leading zeros");
  }
  const items = plugin.get("contributions");
  if (!ts.isArrayLiteralExpression(items) || items.elements.length > 32) fail(items, "inline 0 to 32 contributions");
  const list = plugin.get("services");
  if (!ts.isArrayLiteralExpression(list) || !list.elements.length || list.elements.length > 32) fail(list, "inline 1 to 32 services");
  const ids = new Set<string>();
  const services = list.elements.map((item) => service(item, imports, ids));
  const contributions = items.elements.map((item) => contribution(item, ids));
  const checker = check(file, [...handlers.values()]);
  return { node, identity, services, contributions, handlers, checker };
}
