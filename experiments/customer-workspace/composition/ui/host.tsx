import { isValidElement, type ReactElement, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { OrderEditorProps } from "../order-editor.ts";
import type { orderEditor } from "./editor.ts";
import { type Acquire, session } from "./session.ts";
import { vanilla } from "./vanilla.ts";

type Renderer = Parameters<typeof orderEditor>[0];

function Field({ label, value, onChange }: Parameters<Renderer>[0]) {
  const input = useRef<HTMLInputElement>(null);
  const selection = useRef<{ text: string; start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    // React restores the previous controlled value while the provider resolves.
    const saved = selection.current;
    selection.current = null;
    if (saved?.text === value && input.current === document.activeElement) input.current?.setSelectionRange(saved.start, saved.end);
  });
  return (
    <label style={{ color: "var(--field-label, CanvasText)" }}>
      {label}
      <input
        ref={input}
        type="text"
        style={{ backgroundColor: "var(--field-surface, Field)", color: "var(--field-text, FieldText)" }}
        value={value}
        onChange={({ currentTarget }) => {
          const { value: text, selectionStart: start, selectionEnd: end } = currentTarget;
          if (start !== null && end !== null) selection.current = { text, start, end };
          onChange(text);
        }}
      />
    </label>
  );
}

export const renderField: Renderer = (props) => <Field {...props} />;

export function bindings(acquire: Acquire) {
  function OrderEditor({ orderId, value, onChange }: OrderEditorProps) {
    const [field, setField] = useState<ReactElement | null>(null);
    const active = useRef<ReturnType<typeof session> | null>(null);
    useLayoutEffect(() => {
      const instance = session(
        acquire,
        (output) => {
          if (!isValidElement(output)) throw TypeError("Expected a field");
          // Commit the checked echo before the next keystroke can hit a superseded listener.
          flushSync(() => setField(output));
        },
        () => setField(<span role="alert">Order editor unavailable</span>),
        () => setField(null),
      );
      active.current = instance;
      return instance.dispose;
    }, []);
    useLayoutEffect(() => {
      void active.current?.update({ orderId, value, onChange });
    }, [orderId, value, onChange]);
    return field;
  }

  const views = vanilla((target, props) => {
    const root = createRoot(target);
    const update = (next: OrderEditorProps) => root.render(<OrderEditor {...next} />);
    update(props);
    return { update, dispose: () => root.unmount() };
  });
  return { OrderEditor, views };
}
