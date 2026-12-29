import type { PluginFactory, Provider } from "@pylons/contracts";
import { orderEditor } from "../ui/editor.ts";
import type { EditorPort } from "./bridge.ts";

const handshake = "orders.editor@1.0.0";
const capability = { capabilityId: "private.orders.editor", contractVersion: "1.0.0" };

// Shape is not authority: this adapter is only for the trusted, pinned publisher.
function editorPort(value: unknown): value is EditorPort {
  return (
    !!value &&
    typeof value === "object" &&
    "enter" in value &&
    typeof value.enter === "function" &&
    "renderField" in value &&
    typeof value.renderField === "function"
  );
}

const provider: Provider = {
  async invoke(input, { hostContext, cancellation }) {
    if (input !== handshake || !editorPort(hostContext)) return { success: false, error: { code: "invalid-input" } };
    if (cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
    const { renderField } = hostContext;
    const accepted = await hostContext.enter(async (offer) => offer(() => ({ implementation: orderEditor(renderField), dispose() {} })));
    return { success: true, data: accepted === true ? handshake : null };
  },
};

export const factory: PluginFactory = {
  async activate(scope) {
    const registration = scope.providers.register(capability, provider);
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
