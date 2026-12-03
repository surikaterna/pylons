import { expect, test } from "bun:test";
import slugifyTitle from "../../examples/host-plugin-quickstart/author/slugify-title/package.json" with { type: "json" };
import titleTools from "../../examples/host-plugin-quickstart/author/title-tools/package.json" with { type: "json" };
import { localClock, localContext } from "../../examples/host-plugin-quickstart/fixture-context.js";
import { openTitleHost } from "../../examples/host-plugin-quickstart/host.js";
import operator from "../../examples/host-plugin-quickstart/install/operator.json" with { type: "json" };
import { localPlan, localSource, parseCatalog } from "../../examples/host-plugin-quickstart/local-plan.js";
import { type Approval, composeCatalog } from "../../examples/host-plugin-quickstart/operator-catalog.js";
import { isTitleInput, isTitleOutput } from "../../examples/host-plugin-quickstart/title-contract.js";

const packages = [titleTools, slugifyTitle];
const { approvals } = await composeCatalog("http://127.0.0.1:8080", { packages, operator });

async function inspectTitles(documents: readonly unknown[], approved: readonly Approval[]) {
  const host = await openTitleHost(documents, approved, {
    expiresAt: Date.now() + 60_000,
    authority: {
      async authorize() {
        return { kind: "deny" };
      },
    },
    loader: () => ({
      async load() {
        return { success: false, error: { code: "denied" } };
      },
    }),
  });
  try {
    return { actions: host.actions, findings: host.findings, loadAttempts: host.loadAttempts() };
  } finally {
    await host.runtime.shutdown();
  }
}

function seeds() {
  const action = structuredClone(slugifyTitle);
  const contribution = action.pylons.contributions[0];
  const extension = action.pylons.extensions[0];
  const dependency = extension?.dependencies[0];
  const approval = approvals.find((entry) => entry.definition.pluginId === action.name);
  if (!contribution || !extension || !dependency || !approval) throw new Error("Missing test fixture declaration");
  return { action, contribution, extension, dependency, approval };
}

function independentAction() {
  const { action, contribution, extension, approval } = seeds();
  action.name = "@test/independent";
  contribution.id = "independent-action";
  contribution.metadata.label = "Independent action";
  const provider = { capabilityId: "independent-title", contractVersion: "2" };
  contribution.provider = provider;
  extension.provides = [provider];
  extension.activation.capability = provider;
  return { action, contribution, extension, approval: { ...approval, definition: { ...approval.definition, pluginId: action.name } } };
}

const available = "Generate URL slug";

test("refresh admits the declaration-only owner, exposes only the action, and never loads", async () => {
  const discovery = await inspectTitles(packages, approvals);
  expect(discovery.actions.map(({ label }) => label)).toEqual([available]);
  expect(discovery.findings).toEqual([]);
  expect(discovery.loadAttempts).toBe(0);
});

test("a separately named fixture and capability need no change to the host matcher", async () => {
  const alternate = independentAction();
  const discovery = await inspectTitles([...packages, alternate.action], [...approvals, alternate.approval]);
  expect(discovery.actions.map(({ label }) => label)).toEqual([available, "Independent action"]);
  expect(discovery.loadAttempts).toBe(0);
});

test("the local source checks authorization without a routing identity", async () => {
  const source = localSource(localPlan(parseCatalog(packages), approvals, localContext, localClock.now() + 60_000), localContext);
  const cancellation = { cancelled: false, onCancel: () => ({ dispose() {} }) };
  expect(await source.read({ authorizationId: "other" }, cancellation)).toEqual({ success: false, error: { code: "unauthorized" } });
  const result = await source.read(localContext, cancellation);
  if (!result.success) throw new Error("Expected local plan");
  expect(result.data.schemaVersion).toBe(2);
  expect(Object.isFrozen(result.data.inventory.validity)).toBe(true);
  expect(Object.isFrozen(result.data.inventory.installations.flatMap((entry) => entry.operatorBindings)[0]?.integrity)).toBe(true);
});

test("an unapproved exact release is identified even with otherwise valid metadata", async () => {
  const { action } = seeds();
  action.version = "2.0.1";
  const discovery = await inspectTitles([titleTools, action], approvals);
  expect(discovery.findings).toContainEqual({ code: "unapproved", pluginId: action.name });
  expect(discovery.actions).toEqual([]);
  expect(discovery.loadAttempts).toBe(0);
});

test("unsupported required kind rejects the package rather than leaking supported sibling metadata", async () => {
  const { action, contribution } = seeds();
  action.pylons.contributions.push({ ...contribution, id: "unsupported", kind: "other:required" });
  const discovery = await inspectTitles([titleTools, action], approvals);
  expect(discovery.findings).toContainEqual({ code: "unsupported-required-kind", pluginId: action.name, contributionId: "unsupported" });
  expect(discovery.actions).toEqual([]);
});

test.each([
  [
    "wrong-point",
    ({ contribution }: ReturnType<typeof seeds>) => {
      contribution.metadata.pointId = "other-point";
    },
  ],
  [
    "wrong-point",
    ({ contribution }: ReturnType<typeof seeds>) => {
      contribution.metadata.pointVersion = "2";
    },
  ],
  [
    "wrong-point",
    ({ contribution }: ReturnType<typeof seeds>) => {
      contribution.metadata.owner.definitionVersion = "1.0.1";
    },
  ],
  [
    "provider-mismatch",
    ({ dependency }: ReturnType<typeof seeds>) => {
      dependency.definition.definitionVersion = "1.0.1";
    },
  ],
  [
    "provider-mismatch",
    ({ dependency }: ReturnType<typeof seeds>) => {
      dependency.required = false;
    },
  ],
  [
    "provider-mismatch",
    ({ contribution }: ReturnType<typeof seeds>) => {
      contribution.provider.capabilityId = "missing";
    },
  ],
  [
    "provider-mismatch",
    ({ extension }: ReturnType<typeof seeds>) => {
      extension.activation.capability.capabilityId = "other";
    },
  ],
  [
    "unsupported-contract",
    ({ contribution }: ReturnType<typeof seeds>) => {
      contribution.provider.contractVersion = "3";
    },
  ],
] as const)("%s is visible without a routable action", async (code, change) => {
  const seed = seeds();
  change(seed);
  const discovery = await inspectTitles([titleTools, seed.action], approvals);
  expect(discovery.findings).toContainEqual({ code, pluginId: seed.action.name, contributionId: seed.contribution.id });
  expect(discovery.actions).toEqual([]);
  expect(discovery.loadAttempts).toBe(0);
});

test("an unapproved extension cannot become an action even if its package is approved", async () => {
  const { action, approval, contribution } = seeds();
  const selected: Approval[] = approvals.map((entry) => (entry === approval ? { ...entry, bindings: [] } : entry));
  const discovery = await inspectTitles(packages, selected);
  expect(discovery.findings).toContainEqual({ code: "provider-mismatch", pluginId: action.name, contributionId: contribution.id });
  expect(discovery.actions).toEqual([]);
});

test("a selected provider without an action still conflicts, regardless of inventory order", async () => {
  const alternate = independentAction();
  const { action, contribution } = seeds();
  alternate.extension.provides = [contribution.provider];
  alternate.extension.activation.capability = contribution.provider;
  alternate.action.pylons.contributions = [];
  for (const catalog of [
    [titleTools, alternate.action, action],
    [titleTools, action, alternate.action],
  ]) {
    const discovery = await inspectTitles(catalog, [...approvals, alternate.approval]);
    expect(discovery.actions).toEqual([]);
    expect(discovery.findings).toContainEqual({ code: "duplicate-provider", pluginId: action.name, contributionId: contribution.id });
  }
});

test("another approved declaration-only owner makes the point ambiguous", async () => {
  const alternate = structuredClone(titleTools);
  alternate.name = "@test/other-owner";
  const point = alternate.pylons.contributions[0];
  if (!point) throw new Error("Missing owner contribution");
  point.metadata.owner.pluginId = alternate.name;
  const approval = { definition: { pluginId: alternate.name, definitionVersion: alternate.version }, bindings: [] };
  const discovery = await inspectTitles([...packages, alternate], [...approvals, approval]);
  expect(discovery.actions).toEqual([]);
  expect(discovery.findings).toContainEqual({ code: "duplicate-point-owner" });
});

test("duplicate action keys cannot overwrite one another", async () => {
  const alternate = independentAction();
  alternate.contribution.id = seeds().contribution.id;
  const discovery = await inspectTitles([...packages, alternate.action], [...approvals, alternate.approval]);
  expect(discovery.actions).toEqual([]);
  expect(discovery.findings.map(({ code }) => code)).toEqual(["duplicate-action", "duplicate-action"]);
});

test("invalid package declarations and duplicate catalog or approval rows fail closed", async () => {
  await expect(inspectTitles([{ pylons: {} }], approvals)).rejects.toThrow("Invalid plugin package");
  await expect(inspectTitles([...packages, slugifyTitle], approvals)).rejects.toThrow("invalid-plan");
  await expect(inspectTitles(packages, [...approvals, seeds().approval])).rejects.toThrow("Duplicate operator approval");
});

test.each([undefined, 0, Infinity, Date.now() + 120_000])("the browser host cannot manufacture a missing or invalid grant (%s)", async (expiresAt) => {
  const ports = {
    authority: {
      async authorize(): Promise<{ kind: "deny" }> {
        return { kind: "deny" };
      },
    },
    loader() {
      throw new Error("Loader construction must follow grant validation");
    },
  };
  if (expiresAt === undefined) {
    // @ts-expect-error a caller without an absolute grant is not a valid host
    await expect(openTitleHost(packages, approvals, ports)).rejects.toThrow("grant is no longer current");
  } else {
    await expect(openTitleHost(packages, approvals, { ...ports, expiresAt })).rejects.toThrow("grant is no longer current");
  }
});

test("the app's string v2 input and output domains are bounded", () => {
  expect(["", "a".repeat(200), "a".repeat(201), 42].map(isTitleInput)).toEqual([true, true, false, false]);
  expect(["", "a".repeat(200), "a".repeat(201), 42].map(isTitleOutput)).toEqual([false, true, false, false]);
});
