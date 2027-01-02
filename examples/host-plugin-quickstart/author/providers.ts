import type { Capability, InvocationFailure, PluginFactory, Provider } from "@pylons/contracts";

interface ActionContract {
  readonly input: (value: unknown) => value is string;
  readonly output: (value: unknown) => value is string;
}

interface SingleActionDeclaration {
  readonly pylons: { readonly contributions: readonly { readonly provider: Capability }[] };
}

function failure(code: InvocationFailure["code"]): { success: false; error: InvocationFailure } {
  return { success: false, error: { code } };
}

export function defineAction(pkg: SingleActionDeclaration, contract: ActionContract, run: (title: string) => Promise<string>): PluginFactory {
  const provider: Provider = {
    async invoke(value, { cancellation }) {
      if (cancellation.cancelled) return failure("cancelled");
      if (!contract.input(value)) return failure("invalid-input");
      try {
        const result = await run(value);
        if (cancellation.cancelled) return failure("cancelled");
        if (result === "") return failure("invalid-input");
        return contract.output(result) ? { success: true, data: result } : failure("provider-failed");
      } catch {
        return failure(cancellation.cancelled ? "cancelled" : "provider-failed");
      }
    },
  };

  return {
    async activate({ cancellation, configuration, providers, resources }) {
      if (cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
      const [action] = pkg.pylons.contributions;
      const { values } = configuration;
      if (!action || pkg.pylons.contributions.length !== 1 || !values || typeof values !== "object" || Array.isArray(values) || Object.keys(values).length) {
        return { success: false, error: { code: "unsupported-contract" } };
      }
      const registration = providers.register(action.provider, provider);
      if (!registration.success) return { success: false, error: { code: "initialization-failed" } };
      resources.own({
        async cleanup() {
          registration.data.dispose();
          return { success: true, data: undefined };
        },
      });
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
}
