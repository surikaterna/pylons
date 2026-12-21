import type { Capability, PluginFactory } from "@pylons/contracts";
import type { readRename } from "./request.ts";

// Keep runtime dependencies injected: each saved artifact is a single ESM file.
export function factoryFor(capability: Capability, parse: typeof readRename, trace: string[]): PluginFactory {
  const version = "A";
  return {
    async activate(scope) {
      trace.push(`activate ${version}`);
      const registration = scope.providers.register(capability, {
        async invoke(input) {
          const request = parse(input);
          const proposed = request.name.trim();
          trace.push(`invoke ${version}: ${proposed}`);
          return { success: true, data: proposed };
        },
      });
      if (!registration.success) return { success: false, error: { code: "initialization-failed" } };
      return {
        success: true,
        data: {
          async cleanup() {
            trace.push(`stop ${version}`);
            registration.data.dispose();
            return { success: true, data: undefined };
          },
        },
      };
    },
  };
}
