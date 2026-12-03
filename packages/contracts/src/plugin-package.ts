import { type DeclarationPath, own, parseDeclaration, record, text } from "./declaration-input.js";
import { declarationKeys, isDisplayName, isVersion, readDeclarations, readSchemaVersion } from "./declaration-reader.js";
import type { PluginDefinition } from "./definition.js";
import type { JsonValue } from "./json.js";
import { isPackageName } from "./package-name.js";
import type { ParseFailure, Result } from "./parsing.js";

const releasePattern = /^((?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function isReleaseVersion(value: string): boolean {
  if (!isVersion(value)) return false;
  const match = releasePattern.exec(value);
  if (!match) return false;
  const [, core, prerelease] = match;
  return Boolean(core?.split(".").every((part) => Number.isSafeInteger(Number(part)))) && !prerelease?.split(".").some((part) => /^0[0-9]+$/.test(part));
}

function readPackage(value: JsonValue, path: DeclarationPath): PluginDefinition {
  const input = record(value, path);
  const pluginId = text(own(input, "name"), [...path, "name"], isPackageName);
  const definitionVersion = text(own(input, "version"), [...path, "version"], isReleaseVersion);
  const pylonsPath: DeclarationPath = [...path, "pylons"];
  const pylons = record(own(input, "pylons"), pylonsPath, [...declarationKeys, "displayName"]);
  const schemaVersion = readSchemaVersion(pylons, pylonsPath);
  const displayName = own(pylons, "displayName");
  const name = displayName === undefined ? pluginId : text(displayName, [...pylonsPath, "displayName"], isDisplayName);
  const identity = Object.freeze({ pluginId, name, definitionVersion });
  return Object.freeze({ schemaVersion, identity, ...readDeclarations(pylons, pylonsPath) });
}

export function parsePluginPackage(input: unknown): Result<PluginDefinition, ParseFailure> {
  return parseDeclaration(input, readPackage);
}
