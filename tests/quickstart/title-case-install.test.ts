import { expect, test } from "bun:test";
import { parsePluginPackage } from "@pylons/contracts";
import slug from "../../examples/host-plugin-quickstart/author/slugify-title/package.json" with { type: "json" };
import titleCase from "../../examples/host-plugin-quickstart/author/title-case/package.json" with { type: "json" };
import owner from "../../examples/host-plugin-quickstart/author/title-tools/package.json" with { type: "json" };
import { openTitleHost } from "../../examples/host-plugin-quickstart/host.js";
import installedBefore from "../../examples/host-plugin-quickstart/install/installed.json" with { type: "json" };
import operatorBefore from "../../examples/host-plugin-quickstart/install/operator.json" with { type: "json" };
import installedBoth from "../../examples/host-plugin-quickstart/install-with-title-case/installed.json" with { type: "json" };
import operator from "../../examples/host-plugin-quickstart/install-with-title-case/operator.json" with { type: "json" };
import { composeCatalog, definitionDigest } from "../../examples/host-plugin-quickstart/operator-catalog.js";

const origin = "http://127.0.0.1:8080";
const titleApproval = operator.approvals.find(({ definition }) => definition.pluginId === titleCase.name);
const titleRelease = titleApproval?.releases[0];
if (!titleApproval || !titleRelease) throw new Error("Missing title case approval");

async function discover(packages: readonly unknown[], approvalData: typeof operator) {
  const { approvals } = await composeCatalog(origin, { packages, operator: approvalData });
  const host = await openTitleHost(packages, approvals, {
    expiresAt: Date.now() + 60_000,
    authority: {
      async authorize() {
        return { kind: "deny" };
      },
    },
    loader: () => ({
      async load() {
        throw new Error("Discovery must not load a release");
      },
    }),
  });
  try {
    expect(host.actions).toEqual([]);
    expect(host.loadAttempts()).toBe(0);
    return host.findings;
  } finally {
    await host.runtime.shutdown();
  }
}

test("the installation adds one declaration and approval without replacing original rows", () => {
  expect(installedBoth.declarations).toEqual([...installedBefore.declarations, "title-case.package.json"]);
  expect(operator.approvals).toEqual([...operatorBefore.approvals, titleApproval]);
  expect(operator.trustedPublisherIds).toEqual([...operatorBefore.trustedPublisherIds, titleRelease.publisherId]);
});

test("removing the point owner leaves both actual action declarations undiscoverable", async () => {
  const approvals = operator.approvals.filter(({ definition }) => definition.pluginId !== owner.name);
  const findings = await discover([slug, titleCase], { ...operator, approvals });
  expect(findings.map(({ code }) => code)).toEqual(["missing-point-owner", "missing-point-owner"]);
});

test("a collision in the second declaration cannot make either action routable", async () => {
  const changed = structuredClone(titleCase);
  const [action] = changed.pylons.contributions;
  const [slugAction] = slug.pylons.contributions;
  if (!action || !slugAction) throw new Error("Missing action declaration");
  action.id = slugAction.id;
  const parsed = parsePluginPackage(changed);
  if (!parsed.success) throw new Error("Invalid collision fixture");
  const definitionSha256 = await definitionDigest(parsed.data);
  const approvals = operator.approvals.map((entry) => (entry === titleApproval ? { ...entry, definitionSha256 } : entry));
  const findings = await discover([owner, slug, changed], { ...operator, approvals });
  expect(findings.map(({ code }) => code)).toEqual(["duplicate-action", "duplicate-action"]);
});

test("the real second release must match its own declaration and not collide with the first", async () => {
  const slugRelease = operatorBefore.approvals[1]?.releases[0];
  if (!slugRelease) throw new Error("Missing slug release");
  for (const [change, error] of [
    [{ capability: slugRelease.capability }, "declared browser extension"],
    [{ artifactKey: "not-the-declared-key" }, "declared browser extension"],
    [{ artifactPath: slugRelease.artifactPath }, "Duplicate approved artifact path"],
    [{ container: slugRelease.container }, "Duplicate approved MF container"],
  ] as const) {
    const approvals = operator.approvals.map((entry) => (entry === titleApproval ? { ...entry, releases: [{ ...titleRelease, ...change }] } : entry));
    await expect(composeCatalog(origin, { packages: [owner, slug, titleCase], operator: { ...operator, approvals } })).rejects.toThrow(error);
  }
});
