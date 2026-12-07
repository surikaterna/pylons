import type { PluginFactory } from "@pylons/contracts";

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const metrics = { evaluated: 1, activated: 0, invoked: 0, cleaned: 0 };
Reflect.set(globalThis, "loaderMetrics", metrics);
export const factory = Object.freeze<PluginFactory>({
  async activate(context) {
    metrics.activated++;
    const values = context.configuration.values;
    const minimum = object(values) && typeof values.minimum === "number" ? values.minimum : 1;
    const tenant = object(values) && typeof values.tenant === "string" ? values.tenant : "unassigned";
    let stopped = false;
    const registration = context.providers.register(
      { capabilityId: "validation", contractVersion: "1" },
      {
        async invoke(input, request) {
          if (stopped) return { success: false, error: { code: "unavailable" } };
          metrics.invoked++;
          const title = object(input) && typeof input.title === "string" ? input.title : "";
          const label = typeof request.hostContext === "string" ? request.hostContext : null;
          return { success: true, data: { valid: title.length >= minimum, tenant, label } };
        },
      },
    );
    if (!registration.success) return { success: false, error: { code: "initialization-failed" } };
    return {
      success: true,
      data: {
        async cleanup() {
          if (!stopped) {
            stopped = true;
            registration.data.dispose();
            metrics.cleaned++;
          }
          return { success: true, data: undefined };
        },
      },
    };
  },
});
