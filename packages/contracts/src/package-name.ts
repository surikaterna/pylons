const segment = "[a-z0-9][a-z0-9._-]*";
const unscopedName = new RegExp(`^${segment}$`);
export const scopedName = new RegExp(`^@${segment}/${segment}$`);
const reservedUnscopedNames = new Set(["node_modules", "favicon.ico"]);
export const maxPackageNameLength = 214;

export function isScopedPackageName(name: string): boolean {
  return name.length <= maxPackageNameLength && scopedName.test(name);
}

export function isPackageName(name: string): boolean {
  return isScopedPackageName(name) || (name.length <= maxPackageNameLength && unscopedName.test(name) && !reservedUnscopedNames.has(name));
}
