import { OrderEditor, type OrderEditorProps } from "../order-editor.ts";

export type Mount = {
  readonly update: (props: OrderEditorProps) => void;
  readonly dispose: () => void;
};

export function snapshot(input: OrderEditorProps) {
  const props = OrderEditor.parse(input);
  if (!props) throw TypeError("Invalid OrderEditor props");
  return props;
}

export function vanilla(attach: (target: HTMLElement, props: OrderEditorProps) => Mount) {
  function mount(target: HTMLElement, input: OrderEditorProps): Mount {
    const root = attach(target, snapshot(input));
    let closed = false;
    return {
      update(next) {
        if (closed) throw Error("Disposed OrderEditor");
        root.update(snapshot(next));
      },
      dispose() {
        if (closed) return;
        closed = true;
        root.dispose();
      },
    };
  }

  function open(ref: typeof OrderEditor, input: OrderEditorProps) {
    if (ref !== OrderEditor) throw TypeError("Unknown view");
    const props = snapshot(input);
    return { mount: (target: HTMLElement) => mount(target, props) };
  }

  return { open, mount };
}
