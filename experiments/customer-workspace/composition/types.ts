import { defineService } from "../authoring/definitions.ts";
import type { View, ViewRef } from "./ghost.ts";
import { type ImplementationRef, implementationRef } from "./implementation.ts";
import { OrderEditor, type OrderEditorProps } from "./order-editor.ts";

declare function request<Props>(ref: ViewRef<Props>, props: NoInfer<Props>): void;
declare const summary: ViewRef<{ orderId: string }>;
declare const other: ViewRef<{ count: number }>;
declare const candidate: OrderEditorProps | { message: string };
const props: OrderEditorProps = { orderId: "42", value: "", onChange: (next) => next.trim() };
const service = defineService({ id: "orders.editor", handler: async (id: string) => id });

request(OrderEditor, props);
const parsed = OrderEditor.parse(candidate);
if (parsed) {
  request(OrderEditor, parsed);
  // @ts-expect-error Parsed callbacks still require strings.
  parsed.onChange(42);
} else {
  // @ts-expect-error A blank ID can reject structurally valid props.
  candidate.message;
}
OrderEditor.implementation satisfies ImplementationRef<View<OrderEditorProps>>;
implementationRef<string>("orders.label", "1.0.0") satisfies ImplementationRef<string>;
// @ts-expect-error Bare IDs have no namespace.
implementationRef<string>("label", "1.0.0");
// @ts-expect-error Ranges are not exact.
implementationRef<string>("orders.label", "^1.0.0");
// @ts-expect-error A matching address cannot manufacture a typed ref.
({ id: "orders.editor", version: "1.0.0" }) satisfies ImplementationRef<View<OrderEditorProps>>;
// @ts-expect-error A neutral ref is not a Ghost view.
request(OrderEditor.implementation, props);
// @ts-expect-error Different props contract.
request(other, props);
// @ts-expect-error Missing callback.
request(OrderEditor, { orderId: "42", value: "" });
// @ts-expect-error IDs must be strings.
request(OrderEditor, { ...props, orderId: 42 });
// @ts-expect-error Values must be strings.
request(OrderEditor, { ...props, value: 42 });
// @ts-expect-error Cannot accept a number-only listener.
request(OrderEditor, { ...props, onChange: (next: number) => next });
// @ts-expect-error Listeners must accept every string.
request(OrderEditor, { ...props, onChange: (next: "fixed") => next });
// @ts-expect-error A service is not a view.
request(service, props);
// @ts-expect-error Services cannot replace neutral refs either.
service satisfies typeof OrderEditor.implementation;
// @ts-expect-error Views are not services.
defineService(OrderEditor);
// @ts-expect-error Neutral refs are not services.
defineService(OrderEditor.implementation);
// @ts-expect-error Cannot erase a contract.
OrderEditor.implementation satisfies ImplementationRef<unknown>;
// @ts-expect-error A wider input domain cannot substitute for the exact contract.
summary.implementation satisfies typeof OrderEditor.implementation;
// @ts-expect-error Nor can a narrower one.
OrderEditor.implementation satisfies typeof summary.implementation;
// @ts-expect-error View associations preserve invariance.
OrderEditor satisfies typeof summary;
