import type { View, ViewRef } from "./ghost.ts";
import { implementationRef } from "./implementation.ts";

export type OrderEditorProps = {
  readonly orderId: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
};

function parse(input: unknown): OrderEditorProps | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  if (!("orderId" in input && "value" in input && "onChange" in input)) return undefined;
  const { orderId, value, onChange } = input;
  if (typeof orderId !== "string" || !orderId.trim()) return undefined;
  if (typeof value !== "string" || typeof onChange !== "function") return undefined;
  return { orderId, value, onChange: (next) => onChange(next) };
}

export const OrderEditor: ViewRef<OrderEditorProps> = Object.freeze({
  implementation: implementationRef<View<OrderEditorProps>>("orders.editor", "1.0.0"),
  parse,
});
