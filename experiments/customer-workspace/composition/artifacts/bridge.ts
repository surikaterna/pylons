import { OrderEditor } from "../order-editor.ts";
import { channel } from "../runtime/channel.ts";
import type { orderEditor } from "../ui/editor.ts";

type Render = Parameters<typeof orderEditor>[0];

export function editorWire(renderField: Render) {
  const wire = channel(OrderEditor.implementation);
  function request(current: () => boolean) {
    const local = wire.request(current);
    let used = false;
    const enter: typeof local.hostContext.enter = (provide) => {
      // Consume before even the authority read: it can synchronously reenter.
      if (used) throw Error("closed editor request");
      used = true;
      return local.hostContext.enter(provide);
    };
    return { finish: local.finish, hostContext: Object.freeze({ enter, renderField }) };
  }
  return { ...wire, request };
}

export type EditorPort = ReturnType<ReturnType<typeof editorWire>["request"]>["hostContext"];
