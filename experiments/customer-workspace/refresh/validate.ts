import assert from "node:assert/strict";
import { cwd } from "node:process";
import * as ts from "typescript";
import { extract } from "../authoring/extract/index.ts";

assert(/^\/var\/tmp\/customer-refresh\.\w+\/experiments\/customer-workspace\/authoring$/.test(cwd()));
const binding = extract().bindings.find(({ artifactKey }) => artifactKey === "customers.records");
assert.deepEqual(binding?.handler, { module: "./records.ts", exportName: "records" });

// Check the assignment without evaluating the candidate or exposing ambient host types.
const program = ts.createProgram(["../refresh/records-contract.ts"], {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowImportingTsExtensions: true,
  types: [],
  lib: ["lib.es2022.d.ts"],
  noEmit: true,
  strict: true,
  exactOptionalPropertyTypes: true,
});
const issue = ts.getPreEmitDiagnostics(program)[0];
if (issue) throw Error(`TS${issue.code}: ${ts.flattenDiagnosticMessageText(issue.messageText, " ")}`);
