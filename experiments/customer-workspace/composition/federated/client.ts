import type { ArtifactLoader, PluginFactory } from "@pylons/contracts";
import { fromAbortSignal } from "../../../../packages/contracts/src/abort.ts";
import { createBrowserLoader } from "../../../../packages/loader-mf/src/browser.ts";
import { install } from "../artifacts/install.ts";
import { container, release } from "../artifacts/operator.ts";
import { controlled } from "../browser/consumers.tsx";
import { bindings, renderField } from "../ui/host.tsx";

export type Mode = "discovery" | "authorized" | "denied" | "missing" | "corrupt" | "race";
const lifecycle: string[] = [];
const diagnostics: string[] = [];
const scripts: string[] = [];
const sink = { write: ({ code }: { code: string }) => diagnostics.push(code) };

new MutationObserver((records) => {
  for (const record of records) {
    for (const node of Array.from(record.addedNodes)) {
      if (node instanceof HTMLScriptElement) scripts.push(node.integrity);
    }
  }
}).observe(document, { subtree: true, childList: true });

function traceFactory(factory: PluginFactory): PluginFactory {
  return {
    async activate(context) {
      const result = await factory.activate(context);
      if (!result.success) return result;
      lifecycle.push("activated");
      const cleanup = async () => {
        const stopped = await result.data.cleanup();
        if (stopped.success) lifecycle.push("cleaned");
        return stopped;
      };
      return { success: true, data: { cleanup } };
    },
  };
}

function trace(loader: ArtifactLoader): ArtifactLoader {
  return {
    async load(request) {
      const result = await loader.load(request);
      lifecycle.push(result.success ? "loaded" : result.error.code);
      return result.success ? { success: true, data: traceFactory(result.data) } : result;
    },
  };
}

function mounts({ acquire }: Awaited<ReturnType<typeof install>>) {
  const edits: string[] = [];
  const attempts: string[] = [];
  const published: string[] = [];
  const withdrawn: string[] = [];
  const roots = new Map<string, ReturnType<typeof controlled>>();
  function mount(id: string) {
    const ui = bindings(async (ref) => {
      attempts.push(id);
      const lease = await acquire(ref, fromAbortSignal(new AbortController().signal));
      published.push(id);
      lease.onWithdraw(() => withdrawn.push(id));
      return lease;
    });
    roots.set(id, controlled(id, ui, edits));
  }
  return {
    mount,
    edits,
    attempts,
    published,
    withdrawn,
    update: () => roots.get("plain")?.update("new"),
    dispose() {
      for (const root of roots.values()) root.dispose();
      roots.clear();
    },
  };
}

async function open(mode: Mode) {
  const { options, plan } = release(Number(location.port), sink);
  const loader = createBrowserLoader(mode === "missing" ? { ...options, mappings: [] } : options);
  const gate = Promise.withResolvers<void>();
  let pending = false;
  let denied = false;
  const host = await install(plan, trace(loader), renderField, sink, {
    denied: () => denied,
    async beforePublish() {
      if (mode !== "race") return;
      pending = true;
      await gate.promise;
    },
  });
  denied = mode === "denied";
  const { runtime } = host;
  const ui = mounts(host);
  return {
    ...ui,
    metadata: runtime.metadata().map((entry) => entry.pluginId),
    pending: () => pending,
    resume: () => gate.resolve(),
    withdraw: async () => (await runtime.revoke()).success,
    async close() {
      ui.dispose();
      return (await runtime.shutdown()).success;
    },
    status: () => ({
      lifecycle,
      diagnostics,
      scripts,
      evaluated: Reflect.has(globalThis, container),
      remaining: document.querySelectorAll('script[src^="blob:"]').length,
    }),
  };
}

declare global {
  var openRemote: typeof open;
  var remote: Awaited<ReturnType<typeof open>>;
}

globalThis.openRemote = open;
