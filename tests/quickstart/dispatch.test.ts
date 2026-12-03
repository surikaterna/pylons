import { expect, test } from "bun:test";
import type { PluginFactory } from "@pylons/contracts";
import { defineAction } from "../../examples/host-plugin-quickstart/author/providers.js";
import { slugContract } from "../../examples/host-plugin-quickstart/author/slugify-title/contract.js";
import { factory } from "../../examples/host-plugin-quickstart/author/slugify-title/handler.js";
import slugifyTitle from "../../examples/host-plugin-quickstart/author/slugify-title/package.json" with { type: "json" };
import titleTools from "../../examples/host-plugin-quickstart/author/title-tools/package.json" with { type: "json" };
import { dispatchTitle } from "../../examples/host-plugin-quickstart/dispatch.js";
import { localContext, localSession } from "../../examples/host-plugin-quickstart/fixture-context.js";
import { openTitleHost } from "../../examples/host-plugin-quickstart/host.js";
import operator from "../../examples/host-plugin-quickstart/install/operator.json" with { type: "json" };
import { composeCatalog } from "../../examples/host-plugin-quickstart/operator-catalog.js";

const packages = [titleTools, slugifyTitle];
const { approvals } = await composeCatalog("http://127.0.0.1:8080", { packages, operator });

test("the pre-demand and per-call checks independently reject a denied role", async () => {
  let subject = "local-reader";
  let authorityCalls = 0;
  const session = localSession(() => subject);
  const host = await openTitleHost(packages, approvals, {
    expiresAt: Date.now() + 60_000,
    authority: {
      authorize(request) {
        authorityCalls++;
        return session.authority.authorize(request);
      },
    },
    loader: () => ({
      async load() {
        subject = "local-reader";
        return { success: true, data: factory };
      },
    }),
  });
  const [action] = host.actions;
  try {
    if (!action) throw new Error("Expected an action");
    const denied = await dispatchTitle(host.runtime, session, action, "My First Post");
    expect(denied).toEqual({ ok: false, phase: "authorization", code: "denied" });
    expect(host.loadAttempts()).toBe(0);
    expect(authorityCalls).toBe(0);
    subject = "local-editor";
    const duringDemand = await dispatchTitle(host.runtime, session, action, "My First Post");
    expect(duringDemand).toEqual({ ok: false, phase: "invoke", code: "denied" });
    expect(host.loadAttempts()).toBe(1);
    expect(authorityCalls).toBe(1);
    subject = "local-editor";
    const wrongGrant = { ...localContext, authorizationId: "other" };
    expect(await session.authority.authorize({ verifiedContext: wrongGrant, capability: action.provider, invocation: session.invocation() })).toEqual({
      kind: "deny",
    });
  } finally {
    expect(await host.runtime.shutdown()).toEqual({ success: true, data: undefined });
    expect(host.runtime.snapshots().some(({ state }) => state === "ready")).toBe(false);
  }
});

async function withFactory(
  implementation: PluginFactory,
  check: (host: Awaited<ReturnType<typeof openTitleHost>>, session: ReturnType<typeof localSession>) => Promise<void>,
) {
  const session = localSession(() => "local-editor");
  const host = await openTitleHost(packages, approvals, {
    expiresAt: Date.now() + 60_000,
    authority: session.authority,
    loader: () => ({
      async load() {
        return { success: true, data: implementation };
      },
    }),
  });
  try {
    await check(host, session);
  } finally {
    expect(await host.runtime.shutdown()).toEqual({ success: true, data: undefined });
  }
}

test("v1 runtime records are rejected on both sides of the action boundary", async () => {
  await withFactory(factory, async ({ actions, runtime }, session) => {
    const [action] = actions;
    if (!action) throw new Error("Expected an action");
    const legacyProvider = {
      demand: runtime.demand,
      async invoke() {
        return { success: true, data: { slug: "v1" } } as const;
      },
    };
    expect(await dispatchTitle(legacyProvider, session, action, "My First Post")).toEqual({ ok: false, phase: "output", code: "invalid-output" });
    const v1Input = await runtime.invoke(action.provider, { title: "My First Post" }, session.invocation());
    expect(v1Input).toEqual({ success: false, error: { code: "invalid-input" } });
  });
});

test("a typed author that returns an empty result fails the runtime output guard", async () => {
  await withFactory(
    defineAction(slugifyTitle, slugContract, () => ""),
    async ({ actions, runtime }, session) => {
      const [action] = actions;
      if (!action) throw new Error("Expected an action");
      expect(await dispatchTitle(runtime, session, action, "My First Post")).toEqual({ ok: false, phase: "invoke", code: "provider-failed" });
    },
  );
});
