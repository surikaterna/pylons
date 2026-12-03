import { z } from "zod/v3";
import { checkDeclarationIds, definitionFields, displayNameSchema, type PluginDefinition, versionSchema } from "./definition.js";
import { packageNameSchema } from "./package-name.js";

const releasePattern = /^((?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function isReleaseVersion(value: string): boolean {
  const match = releasePattern.exec(value);
  if (!match) return false;
  const [, core, prerelease] = match;
  return Boolean(core?.split(".").every((part) => Number.isSafeInteger(Number(part)))) && !prerelease?.split(".").some((part) => /^0[0-9]+$/.test(part));
}

const ownPackageFields = z.unknown().superRefine((value, context) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    context.addIssue({ code: "custom", message: "expected package object" });
    return;
  }
  for (const key of ["name", "version", "pylons"]) {
    if (!Object.hasOwn(value, key)) context.addIssue({ code: "custom", path: [key], message: "missing own field" });
  }
});

export const pluginPackageSchema = ownPackageFields
  .pipe(
    z.object({
      name: packageNameSchema,
      version: versionSchema.pipe(z.string().refine(isReleaseVersion)),
      pylons: definitionFields.extend({ displayName: displayNameSchema.optional() }).strict().superRefine(checkDeclarationIds),
    }),
  )
  .transform(({ name, version, pylons }): PluginDefinition => {
    const { displayName, schemaVersion, ...declarations } = pylons;
    return Object.freeze({
      schemaVersion,
      identity: Object.freeze({ pluginId: name, name: displayName ?? name, definitionVersion: version }),
      ...declarations,
    });
  });
