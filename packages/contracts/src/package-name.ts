import { z } from "zod/v3";

const segment = "[a-z0-9][a-z0-9._-]*";
const unscopedName = new RegExp(`^${segment}$`);
const scopedName = new RegExp(`^@${segment}/${segment}$`);
const reservedUnscopedNames = new Set(["node_modules", "favicon.ico"]);
const maxPackageNameLength = 214;

export const scopedPackageNameSchema = z.string().max(maxPackageNameLength).regex(scopedName);

export const packageNameSchema = z
  .string()
  .max(maxPackageNameLength)
  .refine((name) => scopedName.test(name) || (unscopedName.test(name) && !reservedUnscopedNames.has(name)));
