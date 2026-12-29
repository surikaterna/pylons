import { fromAbortSignal } from "../../../../packages/contracts/src/abort.ts";
import type { View } from "../ghost.ts";
import { OrderEditor, type OrderEditorProps } from "../order-editor.ts";
import { channel } from "../runtime/channel.ts";
import { installLocal, LocalTrial } from "../runtime/fixture.ts";
import { orderEditor } from "../ui/editor.ts";
import { bindings, renderField } from "../ui/host.tsx";
import { controlled } from "./consumers.tsx";

class Editors extends LocalTrial<View<OrderEditorProps>> {
  readonly retained: OrderEditorProps[] = [];
  readonly delay = Promise.withResolvers<void>();
  waiting = false;
  replayPair = false;
  make = () => {
    this.created++;
    const editor = orderEditor(renderField);
    const implementation = async (props: OrderEditorProps) => {
      this.retained.push(props);
      if (props.value === "pending") {
        this.waiting = true;
        await this.delay.promise;
      }
      return editor(props);
    };
    const dispose = () => {
      this.disposed++;
      if (!this.replayPair || this.disposed !== 1) return;
      for (const props of this.retained) {
        if (props.orderId === "host" || props.orderId === "plugin") props.onChange("replayed");
      }
    };
    return { implementation, dispose };
  };
}

async function start(shared = false) {
  const trial = new Editors(channel(OrderEditor.implementation));
  trial.replayPair = shared;
  const { runtime, acquire, apply } = await installLocal(trial, "browser");
  const edits: string[] = [];
  function mount(id: string, controller = new AbortController()) {
    const ui = bindings((ref) => acquire(ref, fromAbortSignal(controller.signal)));
    return { ...controlled(id, ui, edits), cancel: () => controller.abort() };
  }
  const pair = shared ? new AbortController() : undefined;
  const host = mount("host", pair);
  const plugin = mount("plugin", pair);
  const plain = mount("plain");
  const view = mount("view");
  return {
    host,
    plugin,
    plain,
    view,
    edits,
    counts: () => [trial.loads, trial.starts, trial.calls, trial.created, trial.disposed, trial.stops, trial.failures],
    replayInitial() {
      const initial = trial.retained.find((props) => props.orderId === "plain" && props.value === "c");
      if (!initial) throw Error("Missing prior controlled render");
      initial.onChange("superseded");
    },
    stale(id?: string) {
      const callbacks = trial.retained.filter((props) => !id || props.orderId === id);
      if (!callbacks.length) throw Error("No saved callbacks");
      for (const props of callbacks) props.onChange("stale");
    },
    waiting: () => trial.waiting,
    release: () => trial.delay.resolve(),
    withdraw: () => trial.withdraw(),
    retire: async () => (await runtime.revoke()).success,
    async remount() {
      if (!(await apply()).success) throw Error("Reapply failed");
      return mount("fresh");
    },
    async close() {
      for (const instance of [host, plugin, plain, view]) instance.dispose();
      return (await runtime.shutdown()).success;
    },
  };
}

declare global {
  var openEditors: typeof start;
  var editors: Awaited<ReturnType<typeof start>>;
  var freshEditor: ReturnType<typeof controlled>;
}

globalThis.openEditors = start;
