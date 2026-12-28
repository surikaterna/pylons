import type { extract } from "./index.js";
import type { readPlugin } from "./reader.js";
import { guards, signature } from "./shape.js";
import { fail } from "./source.js";

type Binding = ReturnType<typeof extract>["bindings"][number];

function provider(argument: string) {
  return `const provider: Provider = {
  async invoke(raw, { cancellation }) {
    if (cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
    let input: JsonValue;
    try {
      input = snapshotJson(raw);
    } catch {
      return { success: false, error: { code: "invalid-input" } };
    }
    if (!validInput(input)) return { success: false, error: { code: "invalid-input" } };
    if (cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
    try {
      const result = await runHandler(${argument});
      if (cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
      const data = snapshotJson(result);
      if (cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
      if (!validResult(data)) return { success: false, error: { code: "provider-failed" } };
      return { success: true, data };
    } catch {
      return { success: false, error: { code: cancellation.cancelled ? "cancelled" : "provider-failed" } };
    }
  },
};`;
}

function activation(binding: Binding) {
  return `function instance(handle: Disposable): ActivatedInstance {
  let pending: ReturnType<ActivatedInstance["cleanup"]> | undefined;
  return {
    cleanup() {
      return pending ??= Promise.resolve().then(() => {
        try {
          handle.dispose();
          return { success: true, data: undefined };
        } catch {
          return { success: false, error: { code: "cleanup-failed" } };
        }
      });
    },
  };
}

export const factory: PluginFactory = {
  async activate({ host, providers, cancellation }) {
    if (cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
    if (host !== "browser") return { success: false, error: { code: "unsupported-contract" } };
    try {
      const registration = providers.register(${JSON.stringify(binding.capability)}, provider);
      if (registration.success) {
        const data = instance(registration.data);
        if (!cancellation.cancelled) return { success: true, data };
        await data.cleanup();
        return { success: false, error: { code: "cancelled" } };
      }
    } catch {
      // Registration errors must not cross the factory boundary.
    }
    return { success: false, error: { code: cancellation.cancelled ? "cancelled" : "initialization-failed" } };
  },
};`;
}

export function checkedHandler(plugin: ReturnType<typeof readPlugin>, binding: Binding) {
  const { exportName } = binding.handler;
  const file = plugin.handlers.get(exportName) ?? fail(plugin.node, `missing handler ${exportName}`);
  return { text: file.text, shape: signature(plugin.checker, file) };
}

export function emitUnit(plugin: ReturnType<typeof readPlugin>, binding: Binding, handler = checkedHandler(plugin, binding)) {
  const { exportName, module } = binding.handler;
  const { input, result, argument } = handler.shape;
  const entry = "./factory.generated.ts";
  const source = `import { snapshotJson, type ActivatedInstance, type Disposable, type JsonValue, type PluginFactory, type Provider } from "@pylons/contracts";
import { ${exportName} as runHandler } from ${JSON.stringify(module)};

${guards(input, result)}

${provider(argument)}

${activation(binding)}
`;
  const sources: Record<string, string> = { [entry]: source, [module]: handler.text };
  return { binding, entry, sources };
}
