import { createBrowserLoader } from "@pylons/loader-mf/browser";
import { tenants } from "../shared/domain.js";
import { DemoHost } from "../shared/host.js";
import { bindLogging, diagnostics } from "../shared/logging.js";
import { loaderOptions, operatorArtifacts } from "../shared/source.js";
import { attachView } from "./view.js";

async function main(): Promise<void> {
  bindLogging();
  const origin = location.origin;
  const artifacts = await operatorArtifacts(origin);
  const host = new DemoHost("browser", origin, createBrowserLoader(loaderOptions(origin, "browser", artifacts, diagnostics)), artifacts);
  // Keep the interactive demo protocol, not the host object or its lifecycle ports.
  Reflect.set(globalThis, "__demoHost", Object.freeze({ command: (value: unknown) => host.respond(value, (output) => structuredClone(output)) }));
  attachView(host);
  for (const scope of tenants) {
    void host.discover(scope).catch(() => diagnostics.write({ level: "error", code: "plan-invalid" }));
  }
}
function infrastructureFailed(): void {
  document.getElementById("status")?.replaceChildren("Infrastructure failed.");
}
main().catch(infrastructureFailed);
