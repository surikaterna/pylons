import { expect, test } from "bun:test";
import slug from "../../examples/host-plugin-quickstart/author/slugify-title/package.json" with { type: "json" };
import titleCase from "../../examples/host-plugin-quickstart/author/title-case/package.json" with { type: "json" };
import owner from "../../examples/host-plugin-quickstart/author/title-tools/package.json" with { type: "json" };
import { dispatchTitle } from "../../examples/host-plugin-quickstart/dispatch.js";
import { localContext, localSession } from "../../examples/host-plugin-quickstart/fixture-context.js";
import { createTitleHost } from "../../examples/host-plugin-quickstart/host.js";
import initial from "../../examples/host-plugin-quickstart/install/operator.json" with { type: "json" };
import withBoth from "../../examples/host-plugin-quickstart/install-with-title-case/operator.json" with { type: "json" };
import { localPlan } from "../../examples/host-plugin-quickstart/local-plan.js";
import { composeCatalog } from "../../examples/host-plugin-quickstart/operator-catalog.js";

function trackedHost() {
  const session = localSession(() => "local-editor");
  let activations = 0;
  let cleanups = 0;
  let invocations = 0;
  const host = createTitleHost({
    authority: session.authority,
    loader: () => ({
      async load({ extension }) {
        const [capability] = extension.provides;
        if (!capability) return { success: false, error: { code: "denied" } };
        return {
          success: true,
          data: {
            async activate({ providers }) {
              activations++;
              const result = providers.register(capability, {
                async invoke() {
                  return { success: true, data: `invocation ${++invocations}` };
                },
              });
              if (!result.success) return { success: false, error: { code: "initialization-failed" } };
              return {
                success: true,
                data: {
                  async cleanup() {
                    cleanups++;
                    return { success: true, data: undefined };
                  },
                },
              };
            },
          },
        };
      },
    }),
  });
  async function apply(packages: readonly unknown[], operator: unknown, revision: string) {
    const { definitions, approvals } = await composeCatalog("http://127.0.0.1:8080", { packages, operator });
    return host.apply(localPlan(definitions, approvals, localContext, revision), approvals);
  }
  const slugSnapshot = () => host.runtime.snapshots().find(({ generation }) => generation.definition.pluginId === slug.name);
  return { host, session, apply, slugSnapshot, counts: () => [host.loadAttempts(), activations, cleanups] };
}

test("one host keeps the ready generation and instance when adding and enabling an unrelated action", async () => {
  const { host, session, apply, slugSnapshot, counts } = trackedHost();
  try {
    const [action] = await apply([owner, slug], initial, "initial");
    if (!action) throw new Error("Missing initial selection");
    expect(await dispatchTitle(host.runtime, session, action, "Hello")).toEqual({ ok: true, output: "invocation 1" });
    const ready = slugSnapshot()?.generation;
    if (!ready) throw new Error("Missing ready generation");
    expect((await apply([owner, slug, titleCase], initial, "staged")).map(({ id }) => id)).toEqual([action.id]);
    expect(await apply([owner, slug, titleCase], withBoth, "approved")).toHaveLength(2);
    expect(slugSnapshot()).toMatchObject({
      state: "ready",
      generation: { generationId: ready.generationId, appliedRevision: "initial", desiredRevision: "approved" },
    });
    expect(await dispatchTitle(host.runtime, session, action, "Again")).toEqual({ ok: true, output: "invocation 2" });
    expect(counts()).toEqual([1, 1, 0]);
  } finally {
    await host.runtime.shutdown();
  }
  expect(counts()).toEqual([1, 1, 1]);
});
