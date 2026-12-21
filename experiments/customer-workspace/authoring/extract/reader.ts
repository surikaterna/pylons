import * as ts from "typescript";
import { check, fail, source } from "./source.ts";

const helpers = new Set(["definePlugin", "defineService", "defineView", "defineTheme", "defineAction"]);
type Imports = { helpers: Set<string>; handlers: Map<string, ts.SourceFile> };

function implementation(name: string, origin: ts.Node) {
  const file = source(`${name}.ts`);
  const statements = file.statements.filter((statement) => {
    if (!ts.isImportDeclaration(statement)) return true;
    if (!statement.importClause?.isTypeOnly || !/^(['"])\.\/contracts\.ts\1$/.test(statement.moduleSpecifier.getText())) {
      fail(statement, "import only types from ./contracts.ts");
    }
    return false;
  });
  const fn = statements[0];
  if (!fn || statements.length !== 1 || !ts.isFunctionDeclaration(fn) || fn.name?.text !== name || !fn.body || fn.asteriskToken) {
    fail(fn ?? origin, `put one named async function ${name} in ${name}.ts with only type imports`);
  }
  const modifiers = fn.modifiers?.map((item) => item.kind);
  if (modifiers?.length !== 2 || !modifiers.includes(ts.SyntaxKind.ExportKeyword) || !modifiers.includes(ts.SyntaxKind.AsyncKeyword)) {
    fail(fn, `use export async function ${name}`);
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
  if (!names.elements.length || path.getText().slice(1, -1) !== path.text) fail(node, "use canonical sibling imports");
  for (const specifier of names.elements) {
    const name = specifier.name.text;
    if (specifier.propertyName || specifier.isTypeOnly || imports.helpers.has(name) || imports.handlers.has(name)) {
      fail(specifier, "import each name once without aliases");
    }
    if (helpers.has(name)) {
      if (path.text !== "./ghost.ts") fail(path, `import ${name} from ./ghost.ts`);
      imports.helpers.add(name);
      continue;
    }
    if (
      !/^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(name) ||
      path.text !== `./${name}.ts` ||
      ["ghost", "definitions", "contracts", "plugin", "alternate", "types"].includes(name)
    ) {
      fail(path, `use a named handler in its own sibling module ./${name}.ts`);
    }
    if (imports.handlers.size >= 32) fail(node, "use at most 32 handlers");
    imports.handlers.set(name, implementation(name, node));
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

function fields(node: ts.Expression, allowed: string[]) {
  if (!ts.isObjectLiteralExpression(node)) fail(node, "inline a plain object");
  const values = new Map<string, ts.Expression>();
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) fail(property, "use plain field: value assignments");
    const key = property.name.text;
    if (!allowed.includes(key)) fail(property, `use only ${allowed.join(", ")}`);
    if (values.has(key)) fail(property, `remove duplicate ${key}`);
    values.set(key, property.initializer);
  }
  const get = (key: string) => values.get(key) ?? fail(node, `add ${key}`);
  return { get, id: () => identifier(get("id")), startup: values.get("startup") };
}

function call(node: ts.Expression, imports: Imports, allowed: string[]) {
  const expected = `call ${allowed.join(" or ")} directly with one object`;
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.questionDotToken || node.typeArguments || node.arguments.length !== 1) {
    fail(node, expected);
  }
  const name = node.expression.text;
  if (!allowed.includes(name) || !imports.helpers.has(name)) fail(node, `${expected} imported from ./ghost.ts`);
  return { name, argument: node.arguments[0] ?? fail(node, expected) };
}

function list(node: ts.Expression) {
  if (!ts.isArrayLiteralExpression(node) || node.elements.length > 32) fail(node, "inline an array with at most 32 items");
  return node.elements;
}

function text(node: ts.Expression) {
  if (!ts.isStringLiteral(node) || !node.text.trim() || node.text.length > 256 || /[\p{Cc}\p{Cs}]/u.test(node.text)) {
    fail(node, "use a nonblank string literal of at most 256 printable characters");
  }
  return node.text;
}

function identifier(node: ts.Expression) {
  const value = text(node);
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value)) fail(node, "use a letter followed by up to 63 letters, digits, underscores or hyphens");
  return value;
}

function handler(node: ts.Expression, imports: Imports) {
  if (!ts.isIdentifier(node) || !imports.handlers.delete(node.text)) fail(node, "use a distinct named handler import for each executable");
  return { module: `./${node.text}.ts`, exportName: node.text };
}

function service(node: ts.Expression, imports: Imports) {
  const { argument } = call(node, imports, ["defineService"]);
  const item = fields(argument, ["id", "handler", "startup"]);
  if (item.startup && item.startup.kind !== ts.SyntaxKind.TrueKeyword) fail(item.startup, "use startup: true or omit startup");
  return { node, id: item.id(), handler: handler(item.get("handler"), imports), startup: Boolean(item.startup) };
}

function color(node: ts.Expression) {
  const value = text(node);
  if (!/^#[a-fA-F0-9]{6}$/.test(value)) fail(node, "use a #RRGGBB token");
  return value;
}

function contribution(node: ts.Expression, imports: Imports) {
  const { name, argument } = call(node, imports, ["defineView", "defineTheme", "defineAction"]);
  if (name === "defineAction") {
    const item = fields(argument, ["id", "handler"]);
    return { node, kind: "action" as const, id: item.id(), handler: handler(item.get("handler"), imports), startup: false };
  }
  if (name === "defineTheme") {
    const item = fields(argument, ["id", "tokens"]);
    const tokens = fields(item.get("tokens"), ["surface", "foreground", "accent"]);
    return {
      node,
      kind: "theme" as const,
      id: item.id(),
      tokens: { surface: color(tokens.get("surface")), foreground: color(tokens.get("foreground")), accent: color(tokens.get("accent")) },
    };
  }
  const item = fields(argument, ["id", "title", "requires"]);
  const requires = list(item.get("requires")).map((reference) => ({ node: reference, id: identifier(reference) }));
  return { node, kind: "view" as const, id: item.id(), title: text(item.get("title")), requires };
}

function unique(items: { id: string; node: ts.Node }[]) {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) fail(item.node, `remove duplicate ID ${item.id}`);
    seen.add(item.id);
  }
}

export function readPlugin(entry: "plugin.ts" | "alternate.ts") {
  const file = source(entry);
  const imports: Imports = { helpers: new Set(), handlers: new Map() };
  const node = entryPoint(file, imports);
  const handlers = [...imports.handlers.values()];
  const plugin = fields(call(node, imports, ["definePlugin"]).argument, ["id", "name", "version", "services", "contributions"]);
  const identity = { pluginId: plugin.id(), name: text(plugin.get("name")), definitionVersion: text(plugin.get("version")) };
  if (!/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(identity.definitionVersion)) {
    fail(plugin.get("version"), "use major.minor.patch with up to nine digits per component and no leading zeros");
  }
  const services = list(plugin.get("services")).map((item) => service(item, imports));
  const contributions = list(plugin.get("contributions")).map((item) => contribution(item, imports));
  unique([...services, ...contributions]);
  const available = new Set(services.map((item) => item.id));
  for (const item of contributions) {
    if (item.kind !== "view") continue;
    unique(item.requires);
    for (const ref of item.requires) {
      if (!available.has(ref.id)) fail(ref.node, `declare service ${ref.id} or remove the requirement`);
    }
  }
  check(file, handlers);
  return { node, identity, services, contributions };
}
