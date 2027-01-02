import { expect, test } from "bun:test";
import type { InvocationContext, PluginFactory } from "@pylons/contracts";
import type { Runtime } from "@pylons/core";
import { defineAction } from "../../examples/host-plugin-quickstart/author/providers.js";
import { slugContract } from "../../examples/host-plugin-quickstart/author/slugify-title/contract.js";
import { factory } from "../../examples/host-plugin-quickstart/author/slugify-title/handler.js";
import slugifyTitle from "../../examples/host-plugin-quickstart/author/slugify-title/package.json" with { type: "json" };
import titleTools from "../../examples/host-plugin-quickstart/author/title-tools/package.json" with { type: "json" };
import { dispatchTitle } from "../../examples/host-plugin-quickstart/dispatch.js";
import { EditorSession } from "../../examples/host-plugin-quickstart/editor-session.js";
import { localSession } from "../../examples/host-plugin-quickstart/fixture-context.js";
import { openTitleHost } from "../../examples/host-plugin-quickstart/host.js";
import operator from "../../examples/host-plugin-quickstart/install/operator.json" with { type: "json" };
import { composeCatalog, definitionDigest } from "../../examples/host-plugin-quickstart/operator-catalog.js";

const packages = [titleTools, slugifyTitle];
const { approvals, mappings } = await composeCatalog("http://127.0.0.1:8080", { packages, operator });

async function heldDispatch() {
  let subject = "local-reader";
  let executions = 0;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const session = localSession(() => subject);
  const host = await openTitleHost(packages, approvals, {
    loader: () => ({
      async load() {
        entered.resolve();
        await release.promise;
        return {
          success: true,
          data: defineAction(slugifyTitle, slugContract, async () => {
            executions++;
            return "my-first-post";
          }),
        };
      },
    }),
  });
  return {
    host,
    session,
    entered,
    release,
    executions: () => executions,
    role: (value: string) => {
      subject = value;
    },
  };
}

test("app dispatch denies before load and after held demand", async () => {
  const { host, session, entered, release, executions, role } = await heldDispatch();
  const [action] = host.actions;
  try {
    if (!action) throw new Error("Expected an action");
    const denied = await dispatchTitle(host.runtime, session, action, "My First Post");
    expect(denied).toEqual({ ok: false, phase: "authorization", code: "denied" });
    expect(host.loadAttempts()).toBe(0);
    expect(executions()).toBe(0);
    role("local-editor");
    const duringDemand = dispatchTitle(host.runtime, session, action, "My First Post");
    await Promise.race([
      entered.promise,
      duringDemand.then(() => {
        throw new Error("Dispatch ended before the held load");
      }),
    ]);
    role("local-reader");
    release.resolve();
    expect(await duringDemand).toEqual({ ok: false, phase: "authorization", code: "denied" });
    expect(executions()).toBe(0);
    role("local-editor");
    expect(await dispatchTitle(host.runtime, session, action, "My First Post")).toEqual({ ok: true, output: "my-first-post" });
    expect(host.loadAttempts()).toBe(1);
    expect(executions()).toBe(1);
  } finally {
    release.resolve();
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

test("an actual title provider gets cancellation, not the editor role or verified context", async () => {
  const contexts: InvocationContext[] = [];
  const implementation: PluginFactory = {
    async activate({ providers }) {
      const [action] = slugifyTitle.pylons.contributions;
      if (!action) throw new Error("Missing slug declaration");
      const registration = providers.register(action.provider, {
        async invoke(_title, context) {
          contexts.push(context);
          return { success: true, data: "my-first-post" };
        },
      });
      if (!registration.success) return { success: false, error: { code: "initialization-failed" } };
      return {
        success: true,
        data: {
          async cleanup() {
            return { success: true, data: undefined };
          },
        },
      };
    },
  };
  await withFactory(implementation, async ({ actions, runtime }, session) => {
    const [action] = actions;
    if (!action) throw new Error("Missing title action");
    expect(await dispatchTitle(runtime, session, action, "My First Post")).toEqual({ ok: true, output: "my-first-post" });
    expect(contexts).toHaveLength(1);
    const [context] = contexts;
    if (!context) throw new Error("Missing provider context");
    expect(Reflect.ownKeys(context)).toEqual(["cancellation"]);
  });
});

test("editor role loss fences a pending click even if the role is restored before demand returns", async () => {
  await withFactory(factory, async (host) => {
    const [action] = host.actions;
    const [mapping] = mappings;
    if (!action || !mapping) throw new Error("Expected an approved action");
    const selected = { ...action, mapping, definitionSha256: await definitionDigest(mapping.definition) };
    const held = Promise.withResolvers<Awaited<ReturnType<typeof host.runtime.demand>>>();
    let subject = "local-editor";
    let invocations = 0;
    const results: string[] = [];
    const editor = new EditorSession(
      localSession(() => subject),
      { publish() {}, note() {}, loads() {}, result: (text) => results.push(text) },
      {
        ...host,
        refresh: async () => [selected],
        runtime: {
          ...host.runtime,
          demand: () => held.promise,
          async invoke() {
            invocations++;
            return { success: true, data: "unexpected result" };
          },
        },
      },
    );
    await editor.refresh();
    const pending = editor.dispatch(selected, "My First Post");
    subject = "local-reader";
    editor.roleChanged();
    subject = "local-editor";
    editor.roleChanged();
    held.resolve({ success: true, data: undefined });
    await pending;
    expect(invocations).toBe(0);
    expect(results.at(-1)).toMatch(/Action denied/);
  });
});

test("v1 runtime records are rejected on both sides of the action boundary", async () => {
  await withFactory(factory, async ({ actions, runtime }, session) => {
    const [action] = actions;
    if (!action) throw new Error("Expected an action");
    const legacyProvider: Pick<Runtime, "demand" | "invoke"> = {
      demand: runtime.demand,
      async invoke() {
        return { success: true, data: { slug: "v1" } };
      },
    };
    expect(await dispatchTitle(legacyProvider, session, action, "My First Post")).toEqual({ ok: false, phase: "output", code: "invalid-output" });
    const request = session.invocation();
    if (!request) throw new Error("Missing editor invocation");
    const v1Input = await runtime.invoke(action.provider, { title: "My First Post" }, request);
    expect(v1Input).toEqual({ success: false, error: { code: "invalid-input" } });
  });
});

test("a typed author that returns an oversized result fails the runtime output guard", async () => {
  await withFactory(
    defineAction(slugifyTitle, slugContract, async () => "x".repeat(201)),
    async ({ actions, runtime }, session) => {
      const [action] = actions;
      if (!action) throw new Error("Expected an action");
      expect(await dispatchTitle(runtime, session, action, "My First Post")).toEqual({ ok: false, phase: "invoke", code: "provider-failed" });
    },
  );
});
