import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { ConfigReplacement, Diagnostic, LifecycleEvent, PluginFactory } from "@pylons/contracts";
import { createClock } from "../../../packages/core/src/host-clock.ts";
import { createRuntime, createVersionOwnership } from "../../../packages/core/src/index.ts";
import { workspace } from "../authoring/runtime/host.ts";
import { admit, approved, capability, context, definition, frame } from "./plan.ts";
import type { CustomerConfig } from "./validate.ts";

const versionOwnership = createVersionOwnership();

type ReplacementProbe = () => Promise<ConfigReplacement | undefined>;

async function load(trace: string[], probe?: ReplacementProbe): Promise<PluginFactory> {
  const { configured } = await import("./configured.ts");
  const plugin = configured(capability, trace, definition.configurationSchema);
  return {
    async activate(scope) {
      const started = await plugin.activate(scope);
      if (!started.success) return started;
      const replace = started.data.replaceConfiguration;
      if (!replace) throw Error("Missing replacement");
      return {
        success: true,
        data: {
          ...started.data,
          async replaceConfiguration(...args) {
            trace.push("replace");
            return (await probe?.()) ?? replace(...args);
          },
        },
      };
    },
  };
}

function coordinator(trace: string[], diagnostics: Diagnostic[], events: LifecycleEvent[], probe?: ReplacementProbe) {
  return createRuntime({
    context,
    host: "browser",
    hostContractVersion: "1",
    clock: createClock(globalThis),
    versionOwnership,
    loader: {
      async load({ binding }) {
        if (!approved(binding)) return { success: false, error: { code: "denied" } };
        const bytes = await readFile(new URL("../authoring/records.ts", import.meta.url));
        if (createHash("sha256").update(bytes).digest("hex") !== binding.integrity.digest) {
          return { success: false, error: { code: "integrity-mismatch" } };
        }
        trace.push("load");
        return { success: true, data: await load(trace, probe) };
      },
    },
    policy: {
      async evaluate({ binding }) {
        return approved(binding) ? { kind: "allow" } : { kind: "deny", code: "unauthorized" };
      },
    },
    bounds: { policy: 2000, load: 2000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 },
    supportedContributionKinds: ["ghost:view", "ghost:theme", "ghost:action"],
    hostCapabilities: [],
    securityStartupCapabilities: [],
    observer: { observe: (event) => events.push(event) },
    diagnostics: { write: (entry) => diagnostics.push(entry) },
  });
}

export function harness(read: () => CustomerConfig, probe?: ReplacementProbe) {
  const trace: string[] = [];
  const diagnostics: Diagnostic[] = [];
  const events: LifecycleEvent[] = [];
  const runtime = coordinator(trace, diagnostics, events, probe);
  const host = workspace(runtime);

  async function publish(edit?: () => void) {
    edit?.();
    const plan = admit(frame(read()));
    trace.push("apply");
    if (!(await runtime.apply(plan)).success) throw Error("Customer apply failed");
    return plan.inventory.revision;
  }

  return { runtime, host, publish, trace, diagnostics, events };
}
