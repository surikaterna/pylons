import type { Capability, InvocationFailure, JsonValue, PluginFactory, Provider } from "@pylons/contracts";

interface ActionContract<Input, Output extends JsonValue> {
  readonly input: (value: unknown) => value is Input;
  readonly output: (value: unknown) => value is Output;
}

interface SingleActionDeclaration {
  readonly pylons: { readonly contributions: readonly { readonly provider: Capability }[] };
}

export const invalidInput = Symbol("invalid input");

function failure(code: InvocationFailure["code"]): { success: false; error: InvocationFailure } {
  return { success: false, error: { code } };
}

function checkedProvider<Input, Output extends JsonValue>(
  contract: ActionContract<Input, Output>,
  handler: (input: Input) => Output | typeof invalidInput,
): Provider {
  return {
    async invoke(value, { cancellation }) {
      if (cancellation.cancelled) return failure("cancelled");
      try {
        if (!contract.input(value)) return failure("invalid-input");
        const result = handler(value);
        if (cancellation.cancelled) return failure("cancelled");
        if (result === invalidInput) return failure("invalid-input");
        return contract.output(result) ? { success: true, data: result } : failure("provider-failed");
      } catch {
        return failure(cancellation.cancelled ? "cancelled" : "provider-failed");
      }
    },
  };
}

export function defineAction<Input, Output extends JsonValue>(
  declaration: SingleActionDeclaration,
  contract: ActionContract<Input, Output>,
  handler: (input: NoInfer<Input>) => NoInfer<Output> | typeof invalidInput,
): PluginFactory {
  const [action] = declaration.pylons.contributions;
  if (!action || declaration.pylons.contributions.length !== 1) throw new Error("Expected one title action declaration");
  const provider = checkedProvider(contract, handler);
  return {
    async activate({ cancellation, configuration, providers, resources }) {
      if (cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
      const { values } = configuration;
      if (!values || typeof values !== "object" || Array.isArray(values) || Object.keys(values).length) {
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
