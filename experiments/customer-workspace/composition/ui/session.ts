import type { View } from "../ghost.ts";
import { OrderEditor, type OrderEditorProps } from "../order-editor.ts";
import { snapshot } from "./vanilla.ts";

type Lease = {
  active(): boolean;
  onWithdraw(notify: () => void): void;
  use<R>(consume: (editor: View<OrderEditorProps>) => R | Promise<R>): Promise<R>;
  dispose(): void;
};
export type Acquire = (ref: typeof OrderEditor.implementation) => Promise<Lease>;

function guarded(props: OrderEditorProps, current: () => boolean): OrderEditorProps {
  return {
    ...props,
    onChange(next) {
      if (current()) props.onChange(next);
    },
  };
}

function sharedLease(request: () => Promise<Lease>) {
  let pending: Promise<Lease> | undefined;
  function get() {
    if (pending) return pending;
    // Install the promise before acquire can synchronously update or close this session.
    let start: (() => void) | undefined;
    pending = new Promise<Lease>((resolve) => {
      start = () => resolve(request());
    });
    start?.();
    return pending;
  }

  function release() {
    void pending?.then(
      (lease) => lease.dispose(),
      () => {},
    );
  }
  return { get, release };
}

// Host-only. One lease per mounted instance, even across controlled updates.
export function session(acquire: Acquire, publish: (output: unknown) => void, failed: (error: unknown) => void, clear: () => void) {
  let closed = false;
  let revision = 0;
  const shared = sharedLease(async () => {
    const lease = await acquire(OrderEditor.implementation);
    lease.onWithdraw(() => {
      if (closed) return;
      closed = true;
      clear();
    });
    return lease;
  });

  function dispose() {
    if (closed) return;
    closed = true;
    shared.release();
  }

  async function update(input: OrderEditorProps) {
    if (closed) return;
    const ticket = ++revision;
    const current = () => !closed && ticket === revision;
    try {
      const props = snapshot(input);
      if (!current()) return;
      const lease = await shared.get();
      if (!current()) return;
      const output = await lease.use((editor) => editor(guarded(props, () => current() && lease.active() && current())));
      if (current()) publish(output);
    } catch (error) {
      if (!current()) return;
      dispose();
      failed(error);
    }
  }
  return { update, dispose };
}
