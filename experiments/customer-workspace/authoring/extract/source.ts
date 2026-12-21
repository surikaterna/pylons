import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import * as ts from "typescript";

const helpers = new Map([
  ["ghost.ts", "d8ccb9a0e2179f8fdf769ca251368d72cd3a98e811fe7ec2d080c48793a227f3"],
  ["definitions.ts", "7722904e6ed0a9324a8e199f05b5e5ba596a446676e428b6f8acf5a5b673a253"],
]);

export function fail(node: ts.Node, reason: string): never {
  const file = node.getSourceFile();
  return problem(file.fileName, file.text, node.getStart(file), reason);
}

function problem(name: string, text: string, offset: number, reason: string): never {
  const lines = text.slice(0, offset).split(/\r\n|[\n\r\u2028\u2029]/);
  throw Error(`${basename(name)}:${lines.length}:${(lines.at(-1)?.length ?? 0) + 1}: ${reason}`);
}

function read(name: string): string {
  const stat = lstatSync(name, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 32768) problem(name, "", 0, "use a regular sibling source of at most 32768 bytes");
  const bytes = readFileSync(name);
  const expected = helpers.get(name);
  if (expected && createHash("sha256").update(bytes).digest("hex") !== expected) problem(name, "", 0, "restore the reviewed helper module");
  const text = bytes.toString("utf8");
  if (!Buffer.from(text).equals(bytes)) problem(name, "", 0, "save source as UTF-8");
  return text;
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
    if (ts.isImportTypeNode(node) || (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)) {
      fail(node, "remove dynamic imports and import types; use only permitted top-level imports");
    }
    if (ts.isToken(node)) checkComments(file.fileName, file.text, node.pos);
    else for (const child of node.getChildren(file)) pending.push({ node: child, depth: depth + 1 });
  }
}

export function source(name: string): ts.SourceFile {
  if (!/^[a-zA-Z][a-zA-Z0-9]{0,63}\.ts$/.test(name)) throw Error("plugin.ts:1:1: use a canonical sibling source");
  const text = read(name);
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
  host.realpath = (path) => path;
  host.fileExists = (path) => files.has(path) || (library(path) && ts.sys.fileExists(path));
  host.readFile = (path) => files.get(path)?.text ?? (library(path) ? ts.sys.readFile(path) : undefined);
  host.getSourceFile = (path, target) => files.get(path) ?? (library(path) ? load(path, target) : undefined);
  return host;
}

export function check(entry: ts.SourceFile, handlers: ts.SourceFile[]) {
  const contracts = source("contracts.ts");
  for (const statement of contracts.statements) {
    if (!ts.isTypeAliasDeclaration(statement)) fail(statement, "keep only payload type aliases in contracts.ts");
  }
  const files = new Map([entry, ...handlers, source("ghost.ts"), source("definitions.ts"), contracts].map((file) => [file.fileName, file]));
  const program = ts.createProgram([entry.fileName], options, compiler(files));
  const issue = program.getSyntacticDiagnostics()[0] ?? ts.getPreEmitDiagnostics(program)[0];
  if (issue) {
    const file = issue.file ?? entry;
    problem(file.fileName, file.text, issue.start ?? 0, `TS${issue.code}: ${ts.flattenDiagnosticMessageText(issue.messageText, " ")}`);
  }
}
