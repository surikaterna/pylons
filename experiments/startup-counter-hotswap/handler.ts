import type { Capability, PluginFactory } from "@pylons/contracts";

export function factoryFor(capability: Capability): PluginFactory {
  return {
    async activate(context) {
      const registration = context.providers.register(capability, {
        async invoke(input) {
          if (typeof input !== "number" || !Number.isSafeInteger(input) || input < 0) return { success: false, error: { code: "invalid-input" } };
          const count = input;
          const next = count + 1; // EDIT_HERE
          return { success: true, data: next };
        },
      });
      if (!registration.success) return { success: false, error: { code: "initialization-failed" } };
      return {
        success: true,
        data: {
          async cleanup() {
            registration.data.dispose();
            return { success: true, data: undefined };
          },
        },
      };
    },
  };
}
