import { createRoot } from "react-dom/client";
import { OrderEditor, type OrderEditorProps } from "../order-editor.ts";
import type { bindings } from "../ui/host.tsx";
import type { Mount } from "../ui/vanilla.ts";

type UI = ReturnType<typeof bindings>;
type Screen = Pick<UI, "OrderEditor"> & { draft: OrderEditorProps };

function Host({ OrderEditor, draft }: Screen) {
  return <OrderEditor {...draft} />;
}

function Plugin({ OrderEditor, draft }: Screen) {
  return <OrderEditor orderId={draft.orderId} value={draft.value} onChange={(text) => draft.onChange(text.trim())} />;
}

function attach(id: string, ui: UI, props: OrderEditorProps): Mount {
  const target = document.body.appendChild(document.createElement("section"));
  if (id === "plain") return ui.views.mount(target, props);
  if (id === "view") return ui.views.open(OrderEditor, props).mount(target);
  const Consumer = id === "plugin" ? Plugin : Host;
  const root = createRoot(target);
  const update = (draft: OrderEditorProps) => root.render(<Consumer OrderEditor={ui.OrderEditor} draft={draft} />);
  update(props);
  return { update, dispose: () => root.unmount() };
}

export function controlled(id: string, ui: UI, edits: string[]) {
  function draft(value: string, version: string): OrderEditorProps {
    return {
      orderId: id,
      value,
      onChange(next) {
        edits.push(`${id}:${version}:${next}`);
        instance.update(draft(next, version));
      },
    };
  }
  const instance = attach(id, ui, draft("", "initial"));
  return { dispose: instance.dispose, update: (value: string) => instance.update(draft(value, "latest")) };
}
