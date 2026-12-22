import type { ArtifactLoader, DiagnosticSink, ParsedResolvedPlan } from "@pylons/contracts";
import { createClock } from "../../../../packages/core/src/host.ts";
import { createVersionOwnership } from "../../../../packages/core/src/index.ts";
import { resolver } from "../runtime/resolver.ts";
import { editorWire } from "./bridge.ts";
import { context } from "./operator.ts";

const versionOwnership = createVersionOwnership();

type Controls = { denied?: () => boolean; beforePublish?: () => Promise<void> };

export async function install(
  plan: ParsedResolvedPlan,
  loader: ArtifactLoader,
  render: Parameters<typeof editorWire>[0],
  diagnostics: DiagnosticSink,
  controls: Controls = {},
) {
  const approved = plan.inventory.installations[0]?.operatorBindings[0];
  if (!approved) throw Error("Missing editor binding");
  const host = resolver(
    editorWire(render),
    {
      context,
      host: "browser",
      hostContractVersion: "1",
      clock: createClock(globalThis),
      versionOwnership,
      loader,
      policy: {
        async evaluate({ binding }) {
          if (binding !== approved || controls.denied?.()) return { kind: "deny", code: "unauthorized" };
          return { kind: "allow" };
        },
      },
      bounds: { policy: 2000, load: 5000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 },
      supportedContributionKinds: ["private:implementation"],
      hostCapabilities: [],
      securityStartupCapabilities: [],
      diagnostics,
    },
    {
      pluginId: "orders",
      extensionId: "implementation",
      allowed: () => true,
      ...(controls.beforePublish && { beforePublish: controls.beforePublish }),
      valid: (value) => typeof value === "function",
      cleanupFailed: () => diagnostics.write({ level: "warn", code: "cleanup-failed" }),
    },
  );
  if (!(await host.runtime.apply(plan)).success) {
    await host.runtime.shutdown();
    throw Error("Editor apply failed");
  }
  return host;
}
