import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parsePluginPackage } from "@pylons/contracts";
import slug from "../../examples/host-plugin-quickstart/author/slugify-title/package.json" with { type: "json" };
import owner from "../../examples/host-plugin-quickstart/author/title-tools/package.json" with { type: "json" };
import installed from "../../examples/host-plugin-quickstart/install/installed.json" with { type: "json" };
import approved from "../../examples/host-plugin-quickstart/install/operator.json" with { type: "json" };
import { composeCatalog, definitionDigest } from "../../examples/host-plugin-quickstart/operator-catalog.js";
import { readInstall } from "../../examples/host-plugin-quickstart/read-install.js";
import { type PresentedAction, sameAction } from "../../examples/host-plugin-quickstart/title-actions.js";

const origin = "http://127.0.0.1:8080";
const packages = [owner, slug];
const ownerApproval = approved.approvals[0];
const slugApproval = approved.approvals[1];
const releaseSeed = slugApproval?.releases[0];
if (!ownerApproval || !slugApproval || !releaseSeed) throw new Error("Missing operator test seed");
const release = releaseSeed;

test("gesture identity compares each MF mapping field, not just the executable digest", async () => {
  const { mappings } = await composeCatalog(origin, { packages, operator: approved });
  const [mapping] = mappings;
  expect(mapping).toBeDefined();
  if (!mapping) throw new Error("Missing mapped release");
  const action: PresentedAction = {
    id: "generate-url-slug",
    label: "Generate URL slug",
    definition: mapping.definition.identity,
    definitionSha256: slugApproval.definitionSha256,
    provider: release.capability,
    mapping,
  };
  expect(sameAction(action, structuredClone(action))).toBe(true);
  expect(sameAction(action, { ...action, definitionSha256: "different" })).toBe(false);
  for (const change of [
    { host: "server" },
    { publisherId: "other_publisher" },
    { container: "other_container" },
    { expose: "./other" },
    { exportName: "another_factory" },
    { executableFiles: [`${origin}/artifacts/alternate.js`] },
    { executableFiles: [...mapping.executableFiles, `${origin}/artifacts/alternate.js`] },
  ] satisfies Partial<PresentedAction["mapping"]>[]) {
    expect(sameAction(action, { ...action, mapping: { ...mapping, ...change } })).toBe(false);
  }
  for (const change of [
    { extensionId: "another_extension" },
    { artifactKey: "another_factory" },
    { artifactVersion: "3.0.0" },
    { locator: `${origin}/artifacts/alternate.js` },
    { loaderId: "another_loader" },
    { integrity: { ...mapping.binding.integrity, digest: "0".repeat(64) } },
  ] satisfies Partial<PresentedAction["mapping"]["binding"]>[]) {
    expect(sameAction(action, { ...action, mapping: { ...mapping, binding: { ...mapping.binding, ...change } } })).toBe(false);
  }
});

test("installation alone never creates an approval or artifact mapping", async () => {
  const operator = { ...approved, approvals: [ownerApproval] };
  const result = await composeCatalog(origin, { packages, operator });
  expect(result.approvals).toEqual([{ definition: ownerApproval.definition, bindings: [] }]);
  expect(result.mappings).toEqual([]);
});

test("rejects uninstalled versions and modified definitions even at the same version", async () => {
  await expect(composeCatalog(origin, { packages: [owner, { ...slug, version: "2.0.1" }], operator: approved })).rejects.toThrow("exact installed");
  const changed = { ...slug, pylons: { ...slug.pylons, displayName: "Changed" } };
  await expect(composeCatalog(origin, { packages: [owner, changed], operator: approved })).rejects.toThrow("exact installed");
});

test.each([
  [{ host: "server" }, "target"],
  [{ hostContractVersion: "2" }, "target"],
  [{ extensionId: "other" }, "declared browser extension"],
  [{ artifactKey: "other" }, "declared browser extension"],
  [{ capability: { capabilityId: "slugify-title.generate", contractVersion: "1" } }, "declared browser extension"],
  [{ publisherId: "other" }, "publisher"],
  [{ artifactPath: "/artifacts/../unapproved.js" }, "artifactPath"],
  [{ artifactPath: "//elsewhere.test/remote.js" }, "artifactPath"],
  [{ artifactPath: "/artifacts/%2e%2e.js" }, "artifactPath"],
  [{ artifactPath: "/artifacts/approved.js?other" }, "artifactPath"],
  [{ digest: "wrong" }, "digest"],
  [{ expose: "./../entry" }, "expose"],
  [{ exportName: "" }, "exportName"],
  [{ artifactVersion: "" }, "artifactVersion"],
])("rejects release mismatch %j", async (change, error) => {
  const operator = { ...approved, approvals: [ownerApproval, { ...slugApproval, releases: [{ ...release, ...change }] }] };
  await expect(composeCatalog(origin, { packages, operator })).rejects.toThrow(error);
});

test("rejects ambiguous declarations, approvals and selected extensions", async () => {
  const duplicateApproval = { ...approved, approvals: [...approved.approvals, slugApproval] };
  const duplicateRelease = { ...approved, approvals: [ownerApproval, { ...slugApproval, releases: [release, release] }] };
  await expect(composeCatalog(origin, { packages: [...packages, slug], operator: approved })).rejects.toThrow("Duplicate installed plugin");
  await expect(composeCatalog(origin, { packages, operator: duplicateApproval })).rejects.toThrow("Duplicate operator approval");
  await expect(composeCatalog(origin, { packages, operator: duplicateRelease })).rejects.toThrow("Duplicate approved extension");
});

function alternateRelease(artifactKey: string, artifactVersion: string) {
  const [extension] = slug.pylons.extensions;
  if (!extension) throw new Error("Missing extension seed");
  const capability = { capabilityId: "fixture.alternate", contractVersion: "2" };
  const second = { ...extension, id: "alternate-provider", artifactKey, provides: [capability], activation: { ...extension.activation, capability } };
  const alternate = {
    ...release,
    extensionId: second.id,
    capability,
    artifactKey,
    artifactVersion,
    artifactPath: "/artifacts/alternate.js",
    container: "fixture_alternate",
  };
  return { extension, second, alternate };
}

async function approvalFor(pkg: typeof slug, releases: (typeof release)[]) {
  const parsed = parsePluginPackage(pkg);
  if (!parsed.success) throw new Error("Invalid extension fixture");
  const { pluginId, definitionVersion } = parsed.data.identity;
  return { definition: { pluginId, definitionVersion }, definitionSha256: await definitionDigest(parsed.data), releases };
}

async function composePair(artifactKey: string, artifactVersion: string, reverse: boolean) {
  const { extension, second, alternate } = alternateRelease(artifactKey, artifactVersion);
  const changed = { ...slug, pylons: { ...slug.pylons, extensions: [extension, second] } };
  const approval = await approvalFor(changed, reverse ? [alternate, release] : [release, alternate]);
  return composeCatalog(origin, { packages: [owner, changed], operator: { ...approved, approvals: [ownerApproval, approval] } });
}

test.each([[false], [true]])("rejects mixed artifact versions for one browser plugin (reverse=%s)", async (reverse) => {
  await expect(composePair("alternate-factory", "3.0.0", reverse)).rejects.toThrow(`Conflicting MF artifact versions for ${slug.name}: 2.0.0, 3.0.0`);
});

test.each([[false], [true]])("rejects shared artifact keys for one browser plugin (reverse=%s)", async (reverse) => {
  await expect(composePair(release.artifactKey, release.artifactVersion, reverse)).rejects.toThrow(
    `Duplicate MF artifact key for ${slug.name}: ${release.artifactKey}`,
  );
});

test.each([[false], [true]])("allows distinct keys at one version for the same plugin (reverse=%s)", async (reverse) => {
  const result = await composePair("alternate-factory", release.artifactVersion, reverse);
  expect(result.mappings.map(({ binding }) => binding.artifactKey).sort()).toEqual([release.artifactKey, "alternate-factory"].sort());
});

test.each([[false], [true]])("allows independent plugins to use different versions and the same key (reverse=%s)", async (reverse) => {
  const { second, alternate } = alternateRelease(release.artifactKey, "3.0.0");
  const independent = { ...slug, name: "@fixture/independent", version: "3.0.0", pylons: { ...slug.pylons, extensions: [second] } };
  const approval = await approvalFor(independent, [alternate]);
  const approvals = reverse ? [approval, slugApproval] : [slugApproval, approval];
  const result = await composeCatalog(origin, { packages: [...packages, independent], operator: { ...approved, approvals: [ownerApproval, ...approvals] } });
  expect(result.mappings.map(({ definition }) => definition.identity.pluginId).sort()).toEqual([slug.name, independent.name].sort());
});

test("refuses ambiguous artifact routes and container names even across different extension IDs", async () => {
  const { extension, second, alternate } = alternateRelease("alternate-factory", release.artifactVersion);
  const changed = { ...slug, pylons: { ...slug.pylons, extensions: [extension, second] } };
  const { definitionSha256 } = await approvalFor(changed, []);
  const check = (artifactPath: string, container: string) => {
    const releases = [release, { ...alternate, artifactPath, container }];
    const operator = { ...approved, approvals: [ownerApproval, { ...slugApproval, definitionSha256, releases }] };
    return composeCatalog(origin, { packages: [owner, changed], operator });
  };
  await expect(check(release.artifactPath, "denial_fixture")).rejects.toThrow("Duplicate approved artifact path");
  await expect(check("/artifacts/denial-fixture.js", release.container)).rejects.toThrow("Duplicate approved MF container");
});

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp("/tmp/opencode/pylons-install-test-");
  try {
    await mkdir(join(root, "declarations"));
    await mkdir(join(root, "artifacts"));
    await Bun.write(join(root, "installed.json"), JSON.stringify(installed));
    await Bun.write(join(root, "operator.json"), JSON.stringify(approved));
    await Bun.write(join(root, "declarations", "slugify-title.package.json"), JSON.stringify(slug));
    await Bun.write(join(root, "declarations", "title-tools.package.json"), JSON.stringify(owner));
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("does not discover declarations or authorize executable files from ambient directory entries", async () => {
  await fixture(async (root) => {
    await writeFile(join(root, "declarations", "unlisted.package.json"), "invalid json");
    await writeFile(join(root, "artifacts", "slugify-title.js"), "throw new Error('not approved')");
    await Bun.write(join(root, "operator.json"), JSON.stringify({ ...approved, approvals: [ownerApproval] }));
    const snapshot = await readInstall(root);
    expect(snapshot.artifact("/artifacts/slugify-title.js")).toBeUndefined();
    expect((await snapshot.checkedCatalog(new AbortController().signal)).payload.packages).toEqual(packages);
  });
});

test("rejects missing, modified, oversized, and symlinked approved artifacts at startup", async () => {
  await fixture(async (root) => {
    const artifact = join(root, "artifacts", "slugify-title.js");
    await expect(readInstall(root)).rejects.toThrow(/ENOENT/);
    await writeFile(artifact, "globalThis.notApproved = true");
    await expect(readInstall(root)).rejects.toThrow("Unapproved remote script");
    await writeFile(artifact, new Uint8Array(16_385));
    await expect(readInstall(root)).rejects.toThrow("Not a bounded regular install file");
    const outside = join(root, "unlisted.js");
    await rename(artifact, outside);
    await symlink(outside, artifact);
    await expect(readInstall(root)).rejects.toThrow(/ELOOP/);
    await rename(join(root, "artifacts"), join(root, "unlisted"));
    await symlink(join(root, "unlisted"), join(root, "artifacts"));
    await expect(readInstall(root)).rejects.toThrow("Not an install directory");
  });
});

test("rejects traversal and symlinks in declared metadata paths", async () => {
  await fixture(async (root) => {
    const manifest = join(root, "installed.json");
    await Bun.write(manifest, JSON.stringify({ ...installed, declarations: ["../unlisted.package.json"] }));
    await expect(readInstall(root)).rejects.toThrow("declaration filename");
    await Bun.write(manifest, JSON.stringify(installed));
    const declaration = join(root, "declarations", "slugify-title.package.json");
    const outside = join(root, "unlisted.package.json");
    await rename(declaration, outside);
    await symlink(outside, declaration);
    await expect(readInstall(root)).rejects.toThrow(/ELOOP/);
  });
});
