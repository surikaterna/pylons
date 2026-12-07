import { expect, test } from "bun:test";
import {
  type Dependency,
  parseConfigSideband,
  parseInstallationInventory,
  parsePluginDefinition,
  parsePluginPackage,
  parseResolvedPlan,
} from "../src/index.js";
import { binding, config, definition, extension, inventory, plan } from "./fixtures.js";

const packageName = "@pylons-demo/basic-validation";
const release = "1.0.0";
const { identity: _identity, ...declarations } = definition(true);
const author = { name: packageName, version: release, pylons: declarations };
const ref = { pluginId: packageName, definitionVersion: release };
const dependency: Dependency = {
  kind: "plugin",
  definition: { pluginId: "@another-scope/basic-validation", definitionVersion: "portable-v2" },
  required: true,
};

test("projects exact identity and canonical fields; npm envelope data is not projected", () => {
  const metadata = { title: "before" };
  const fields = {
    ...declarations,
    contributions: [{ id: "c", kind: "example:validation", required: true, metadata }, ...declarations.contributions],
    extensions: [{ ...extension, dependencies: [dependency] }],
    dependencies: [dependency],
  };
  const parsed = parsePluginPackage({
    ...author,
    private: true,
    scripts: { build: "not executed" },
    exports: { ".": "./dist/unresolved.js" },
    dependencies: { "unrelated-npm-module": "^2.0.0" },
    identity: { pluginId: "ignored" },
    pylons: { ...fields, displayName: "Validation Tools" },
  });
  if (!parsed.success) throw new Error("expected valid package");
  expect(parsed.data).toEqual({ identity: { ...ref, name: "Validation Tools" }, ...fields });
  const normalized = parsePluginDefinition(parsed.data);
  if (!normalized.success) throw new Error("expected valid normalized definition");
  expect(JSON.stringify(normalized.data)).toBe(JSON.stringify(parsed.data));
  metadata.title = "after";
  expect(parsed.data.contributions[0]?.metadata).toEqual({ title: "before" });
  expect(parsed.data.extensions[0]?.hostContractVersion).toBe("1");
  expect(parsed.data.extensions[0]?.provides[0]?.contractVersion).toBe("1");
  expect(Object.isFrozen(parsed.data.identity)).toBe(true);
  expect(Object.isFrozen(parsed.data)).toBe(true);
});

test.each([
  "example",
  "@scope/pkg",
  "@scope/node_modules",
  "@scope/favicon.ico",
  "@scope.with-dots/p_kg-2.0",
  "constructor",
  `@s/${"a".repeat(211)}`,
])("accepts portable package name %s and defaults its display name verbatim", (name) => {
  const parsed = parsePluginPackage({ ...author, name });
  if (!parsed.success) throw new Error("expected valid package name");
  expect(parsed.data.identity).toEqual({ pluginId: name, name, definitionVersion: release });
});

test.each([
  "node_modules",
  "favicon.ico",
  "__proto__",
  ".hidden",
  "Some-Plugin",
  "has space",
  "pkg\n",
  "unscoped/name",
  "@scope",
  "@/pkg",
  "@scope/",
  "@Scope/pkg",
  "@scope/Pkg",
  "@../pkg",
  "@scope/..",
  "@scope/.",
  "@scope/.hidden",
  "@scope/_internal",
  "@scope/%2e%2e",
  "@scope/a%2fb",
  "@scope/a\\b",
  "@scope//pkg",
  "@scope/pkg/more",
  "@scope/pkg?query",
  "@scope/pkg#fragment",
  "https://scope/pkg",
  `@s/${"a".repeat(212)}`,
])("rejects reserved, nonportable or ambiguous package name %p", (name) => {
  expect(parsePluginPackage({ ...author, name }).success).toBe(false);
  if (name.includes("/") || name.startsWith("@")) {
    expect(parsePluginDefinition({ ...definition(), identity: { ...definition().identity, pluginId: name } }).success).toBe(false);
    expect(parseConfigSideband({ ...config(), definition: { ...ref, pluginId: name } }).success).toBe(false);
  }
});

test.each([
  "0.0.0",
  "2.3.4-rc.2",
  "2.3.4-01a+build.007",
  "1.0.0+build.001",
  "9007199254740991.0.0",
  `1.2.3+${"a".repeat(122)}`,
])("preserves exact release version %s without canonicalizing", (version) => {
  const result = parsePluginPackage({ ...author, version });
  if (!result.success) throw new Error("expected valid version");
  expect(result.data.identity.definitionVersion).toBe(version);
});

test.each([
  1,
  "",
  "v1.0.0",
  " 1.0.0",
  "1.0.0\n",
  "1",
  "1.0",
  "01.0.0",
  "1.0.0-rc.01",
  "1.0.0-rc..2",
  "1.0.0-",
  "1.0.0+",
  "1.0.0+build_2",
  "1.0.0.0",
  "^1.0.0",
  "1.x",
  "latest",
  "9007199254740992.0.0",
  `1.2.3+${"a".repeat(123)}`,
])("rejects non-release or out-of-bound version %p", (version) => {
  expect(parsePluginPackage({ ...author, version }).success).toBe(false);
});

test("keeps authoring and portable normalized input separate, with no shape fallback", () => {
  const { name: _name, ...noName } = author;
  const { version: _version, ...noVersion } = author;
  const { pylons: _pylons, ...noPylons } = author;
  for (const invalid of [
    definition(),
    { ...noPylons, ...definition() },
    { ...author, pylons: definition() },
    { ...author, pylons: { ...declarations, identity: { ...ref, name: packageName } } },
    { ...author, pylons: { ...declarations, actions: [] } },
    { ...author, pylons: { ...declarations, pluginId: packageName } },
    { ...author, pylons: { ...declarations, displayName: "" } },
    { ...author, pylons: { ...declarations, displayName: null } },
    { ...author, pylons: { ...declarations, displayName: "a".repeat(257) } },
    { ...author, pylons: { ...declarations, ["__proto__"]: {} } },
    { ...author, pylons: { ...declarations, schemaVersion: 2 } },
    { ...author, pylons: { ...declarations, extensions: [{ ...extension, artifactKey: packageName }] } },
    { ...author, pylons: { schemaVersion: 1, contributions: [], extensions: [] } },
    { ...author, pylons: null },
    { ...author, pylons: [] },
    { ...author, pylons: JSON.stringify(declarations) },
    { ...author, name: 7 },
    JSON.stringify(author),
    noName,
    noVersion,
    noPylons,
  ]) {
    expect(parsePluginPackage(invalid).success).toBe(false);
  }
  expect(parsePluginDefinition(author).success).toBe(false);
  expect(parsePluginDefinition(declarations).success).toBe(false);
  expect(parsePluginDefinition(definition()).success).toBe(true);
});

test("requires own JSON data; accepts null-prototype records without invoking getters", () => {
  let invoked = false;
  const accessor = {
    ...author,
    get name() {
      invoked = true;
      return packageName;
    },
  };
  expect(parsePluginPackage(accessor)).toEqual({ success: false, error: { code: "invalid-json", issues: [] } });
  expect(invoked).toBe(false);
  const inherited: unknown = Object.create(author);
  expect(parsePluginPackage(inherited).success).toBe(false);
  const own: unknown = Object.assign(Object.create(null), author);
  expect(parsePluginPackage(own).success).toBe(true);
});

test("reuses canonical collision checks and safe issue paths for package input", () => {
  const contributions = [...declarations.contributions, ...declarations.contributions];
  expect(parsePluginPackage({ ...author, pylons: { ...declarations, contributions } }).success).toBe(false);
  const parsed = parsePluginPackage({ ...author, pylons: { ...declarations, extensions: [extension, extension] } });
  expect(parsed).toEqual({
    success: false,
    error: { code: "invalid-contract", issues: [{ path: ["pylons", "extensions"], category: "coherence" }] },
  });
  const unknownKey = parsePluginPackage({ ...author, pylons: { ...declarations, secret: "sensitive" } });
  expect(unknownKey.success).toBe(false);
  expect(JSON.stringify(unknownKey)).not.toContain("secret");
  expect(JSON.stringify(unknownKey)).not.toContain("sensitive");
});

test("scoped IDs do not change unrelated IDs or existing unscoped normalized IDs and versions", () => {
  for (const id of ["UpperCase.Legacy", "node_modules", "favicon.ico", "Constructor", `a${"x".repeat(255)}`]) {
    const original = definition();
    expect(parsePluginDefinition({ ...original, identity: { ...original.identity, pluginId: id } }).success).toBe(true);
  }
  expect(parsePluginDefinition({ ...definition(true), extensions: [{ ...extension, id: packageName }] }).success).toBe(false);
  expect(parsePluginDefinition({ ...definition(true), extensions: [{ ...extension, artifactKey: packageName }] }).success).toBe(false);
  const capability = { capabilityId: packageName, contractVersion: "independent" };
  expect(parsePluginDefinition({ ...definition(true), extensions: [{ ...extension, provides: [capability] }] }).success).toBe(false);
  expect(parseInstallationInventory({ ...inventory(), scope: { hostId: packageName, tenantId: "tenant" } }).success).toBe(false);
  const invalid = { ...dependency, definition: { ...ref, pluginId: "@scope/.." } };
  for (const pylons of [
    { ...declarations, dependencies: [invalid] },
    { ...declarations, extensions: [{ ...extension, dependencies: [invalid] }] },
  ]) {
    expect(parsePluginPackage({ ...author, pylons }).success).toBe(false);
  }
});

test("propagates scoped identities through exact inventory, config and plan references without short-ID collisions", () => {
  const other = { pluginId: "@other/basic-validation", definitionVersion: release };
  const parsed = parsePluginPackage(author);
  if (!parsed.success) throw new Error("expected valid package");
  const portable = parsed.data;
  const installations = [ref, other].map((definition) => ({
    definition,
    enabled: true,
    selectedExtensions: [extension.id],
    operatorBindings: [binding],
  }));
  const configs = [
    { ...config(), definition: ref },
    { ...config(), definition: other },
  ];
  const resolved = {
    ...plan(true),
    inventory: { ...inventory(true), installations },
    configs,
    definitions: [portable, { ...portable, identity: { ...other, name: "Other Validation" } }],
  };
  expect(parseInstallationInventory(resolved.inventory).success).toBe(true);
  expect(parseConfigSideband(configs[0]).success).toBe(true);
  expect(parseResolvedPlan(resolved).success).toBe(true);
  for (const definition of [{ ...ref, pluginId: "basic-validation" }, { ...ref, definitionVersion: `${release}+exact` }, other]) {
    expect(parseResolvedPlan({ ...resolved, configs: [{ ...config(), definition }, configs[1]] }).success).toBe(false);
  }
  const collision = [
    { ...installations[0], definition: ref },
    { ...installations[0], definition: { ...ref, definitionVersion: "1.0.1" } },
  ];
  expect(parseInstallationInventory({ ...resolved.inventory, installations: collision }).success).toBe(false);
});
