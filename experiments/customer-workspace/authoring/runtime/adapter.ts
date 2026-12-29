import type { Capability, JsonValue, PluginFactory, Provider } from "@pylons/contracts";
import { snapshotJson } from "../../../../packages/contracts/src/snapshot.ts";
import type { Handler } from "../definitions.ts";

export type LocalArtifact = { digest: string; load(trace: string[]): Promise<PluginFactory> };
type Guard<T> = (value: unknown) => value is T;
type Boundary<I, O> = { input: Guard<I>; output: Guard<O> };

export function factory<I extends JsonValue, O extends JsonValue>(
  capability: Capability,
  guard: Boundary<I, O>,
  run: Handler<NoInfer<I>, NoInfer<O>>,
  trace: string[],
): PluginFactory {
  const key = capability.capabilityId;
  const provider: Provider = {
    async invoke(input, context) {
      const payload = snapshotJson(input);
      if (!guard.input(payload)) return { success: false, error: { code: "invalid-input" } };
      if (context.cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
      trace.push(`invoke ${key}`);
      const result = snapshotJson(await run(payload));
      if (!guard.output(result)) return { success: false, error: { code: "provider-failed" } };
      return { success: true, data: result };
    },
  };
  return {
    async activate(scope) {
      const registration = scope.providers.register(capability, provider);
      if (!registration.success) return { success: false, error: { code: "initialization-failed" } };
      trace.push(`start ${key}`);
      return {
        success: true,
        data: {
          async cleanup() {
            registration.data.dispose();
            trace.push(`stop ${key}`);
            return { success: true, data: undefined };
          },
        },
      };
    },
  };
}
