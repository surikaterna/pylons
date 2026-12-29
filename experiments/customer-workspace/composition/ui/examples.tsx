import { type OrderEditorProps, OrderEditor as ref } from "../order-editor.ts";
import type { bindings } from "./host.tsx";
import type { vanilla } from "./vanilla.ts";

type JSXPort = Pick<ReturnType<typeof bindings>, "OrderEditor">;

export function Host({ OrderEditor, draft }: JSXPort & { draft: OrderEditorProps }) {
  return <OrderEditor {...draft} />;
}

export function Plugin({ OrderEditor, save }: JSXPort & { save: (next: string) => void }) {
  return <OrderEditor orderId="42" value="" onChange={(next) => save(next.trim())} />;
}

export function plain(views: ReturnType<typeof vanilla>, target: HTMLElement, draft: OrderEditorProps) {
  const instance = views.open(ref, draft).mount(target);
  instance.update({ ...draft, value: "Approved" });
  instance.dispose();
}

declare const ui: ReturnType<typeof bindings>;
declare const props: OrderEditorProps;
declare const target: HTMLElement;
// @ts-expect-error Missing listener.
<ui.OrderEditor orderId="42" value="" />;
// @ts-expect-error Controlled values are strings.
<ui.OrderEditor {...props} value={42} />;
// @ts-expect-error Must accept every string.
<ui.OrderEditor {...props} onChange={(next: "fixed") => next} />;
// @ts-expect-error A neutral implementation ref is not a view.
ui.views.open(ref.implementation, props);
// @ts-expect-error A listener is required before opening.
ui.views.open(ref, { orderId: "42", value: "" });
// @ts-expect-error No selector or arbitrary object targets.
ui.views.mount("#editor", props);
const mounted = ui.views.mount(target, props);
// @ts-expect-error Updates retain the same props contract.
mounted.update({ ...props, orderId: 42 });
// @ts-expect-error Consumers never receive lease access.
mounted.use();
