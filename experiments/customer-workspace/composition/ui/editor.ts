import type { View } from "../ghost.ts";
import type { OrderEditorProps } from "../order-editor.ts";

type Field = {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
};

// The provider needs one controlled field, not a component library or a DOM root.
export function orderEditor(renderField: (field: Field) => unknown): View<OrderEditorProps> {
  return ({ orderId, value, onChange }) => renderField({ label: `Order ${orderId}`, value, onChange });
}
