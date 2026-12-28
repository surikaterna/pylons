import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { basename, dirname } from "node:path";
import * as ts from "typescript";

// Pack this same text for editors; extraction never trusts author-controlled resolution.
export const helperModule = "@pylons/authoring";
export const declarations = `
type Handler = (input: never) => Promise<unknown>;
type Service<Id extends string, Run extends Handler> = { id: Id; handler: Run; startup?: true };
export declare function defineService<const Id extends string, Run extends Handler>(
  service: Service<Id, Run>
): Service<Id, Run>;
type Contribution<Id extends string> = {
  id: string;
  kind: \`\${string}:\${string}\`;
  required: boolean;
  requires: readonly [Id];
  metadata: Readonly<Record<string, string>>;
};
export declare function definePlugin<
  const Id extends string,
  const Services extends readonly Service<string, Handler>[],
  const Contributions extends readonly Contribution<NoInfer<Services[number]["id"]>>[]
>(
  plugin: { id: Id; name: string; version: string; services: Services; contributions: Contributions }
): { id: Id; services: Services; name: string; version: string; contributions: Contributions };
`;

export function fail(node: ts.Node, reason: string): never {
  const file = node.getSourceFile();
  return problem(file.fileName, file.text, node.getStart(file), reason);
}

function problem(name: string, text: string, offset: number, reason: string): never {
  const lines = text.slice(0, offset).split(/\r\n|[\n\r\u2028\u2029]/);
  throw Error(`${basename(name)}:${lines.length}:${(lines.at(-1)?.length ?? 0) + 1}: ${reason}`);
}

function read(path: string): string {
  const buffer = Buffer.alloc(32769);
  let fd: number | undefined;
  let size = 0;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size >= buffer.length) throw Error();
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size !== stat.size) throw Error();
  } catch {
    return problem(path, "", 0, "use a regular non-symlink source of at most 32768 bytes");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
  } catch {
    return problem(path, "", 0, "save source as UTF-8");
  }
}

function checkComment(name: string, text: string, start: number, end: number) {
  const comment = text.slice(start, end);
  if (!comment.includes("@") && !comment.startsWith("///")) return;
  // Parse in isolation so the no-directives rule also covers non-leading comments.
  // The pinned compiler records pragmas and diagnostic suppressions separately.
  let parsed: ts.SourceFile;
  try {
    parsed = ts.createSourceFile("comment.ts", comment, ts.ScriptTarget.ES2022);
  } catch {
    return problem(name, text, start, "remove malformed compiler directive and fix the source");
  }
  const pragma = "pragmas" in parsed && parsed.pragmas instanceof Map && parsed.pragmas.size > 0;
  const suppression = "commentDirectives" in parsed && Array.isArray(parsed.commentDirectives) && parsed.commentDirectives.length > 0;
  if (pragma || suppression) problem(name, text, start, "remove compiler directives and fix the source");
}

function checkComments(name: string, text: string, offset: number) {
  const inspect = (start: number, end: number) => checkComment(name, text, start, end);
  ts.forEachLeadingCommentRange(text, offset, inspect);
  ts.forEachTrailingCommentRange(text, offset, inspect);
}

// Bound the tree before the compiler's recursive passes. Token trivia distinguishes comments from literal text.
function preflight(file: ts.SourceFile) {
  const pending: { node: ts.Node; depth: number }[] = [{ node: file, depth: 0 }];
  for (let item = pending.pop(); item; item = pending.pop()) {
    const { node, depth } = item;
    if (depth > 128) fail(node, "simplify expressions and types to at most 128 syntax levels");
    // TS 5.9 can misdecode mixed Unicode escapes, so inspect the token spelling without trivia.
    if ((ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && node.getText(file).includes("\\")) {
      fail(node, "write identifiers without escapes");
    }
    if (node.kind === ts.SyntaxKind.AnyKeyword) fail(node, "replace explicit any with a concrete type or unknown");
    if (
      ts.isImportTypeNode(node) ||
      ts.isImportEqualsDeclaration(node) ||
      ts.isMetaProperty(node) ||
      (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
    ) {
      fail(node, "remove dynamic imports and import types; use only permitted top-level imports");
    }
    if (ts.isToken(node)) checkComments(file.fileName, file.text, node.pos);
    else for (const child of [...node.getChildren(file)].reverse()) pending.push({ node: child, depth: depth + 1 });
  }
}

export function source(path: string): ts.SourceFile {
  const name = basename(path);
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}\.ts$/.test(name)) problem(name, "", 0, "use a canonical sibling source");
  const text = read(path);
  let file: ts.SourceFile;
  try {
    file = ts.createSourceFile(`/author/${name}`, text, ts.ScriptTarget.ES2022, true);
  } catch {
    // Malformed leading references can abort parsing before a source tree exists.
    checkComments(name, text, 0);
    return problem(name, text, 0, "cannot parse source; simplify deeply nested syntax");
  }
  preflight(file);
  return file;
}

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2022.d.ts"],
  types: [],
  allowImportingTsExtensions: true,
  noEmit: true,
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  noImplicitOverride: true,
  noFallthroughCasesInSwitch: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  verbatimModuleSyntax: true,
};

// Resolution sees only the grammar-approved snapshot and the pinned compiler's standard library.
function compiler(files: Map<string, ts.SourceFile>) {
  const host = ts.createCompilerHost(options);
  const lib = dirname(host.getDefaultLibFileName(options));
  const library = (path: string) => dirname(path) === lib && /^lib\.[a-z0-9.]+\.d\.ts$/.test(basename(path));
  const load = host.getSourceFile;
  host.getCurrentDirectory = () => "/author";
  host.directoryExists = (path) => path === "/author" || path === lib;
  host.getDirectories = () => [];
  host.readDirectory = () => [];
  host.realpath = (path) => path;
  host.fileExists = (path) => files.has(path) || (library(path) && ts.sys.fileExists(path));
  host.readFile = (path) => files.get(path)?.text ?? (library(path) ? ts.sys.readFile(path) : undefined);
  host.getSourceFile = (path, target) => files.get(path) ?? (library(path) ? load(path, target) : undefined);
  return host;
}

export function check(entry: ts.SourceFile, handlers: ts.SourceFile[]) {
  const helpers = ts.createSourceFile("/author/helpers.d.ts", declarations, ts.ScriptTarget.ES2022, true);
  const files = new Map([entry, ...handlers, helpers].map((file) => [file.fileName, file]));
  const host = compiler(files);
  host.resolveModuleNames = (names) =>
    names.map((name) => {
      if (name === helperModule) return { resolvedFileName: helpers.fileName };
      const path = `/author/${name.slice(2)}`;
      return name.startsWith("./") && files.has(path) ? { resolvedFileName: path } : undefined;
    });
  const program = ts.createProgram([entry.fileName], options, host);
  const issue = program.getSyntacticDiagnostics()[0] ?? ts.getPreEmitDiagnostics(program)[0];
  if (issue) {
    const file = issue.file ?? entry;
    problem(file.fileName, file.text, issue.start ?? 0, `TS${issue.code}: ${ts.flattenDiagnosticMessageText(issue.messageText, " ")}`);
  }
  return program.getTypeChecker();
}
