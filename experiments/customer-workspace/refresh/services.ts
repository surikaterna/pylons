import { fromAbortSignal } from "../../../packages/contracts/src/abort.ts";
import { artifacts, definition } from "../authoring/runtime/generated.ts";
import { object } from "../authoring/runtime/guards.ts";
import { workspace } from "../authoring/runtime/host.ts";
import { install, versionOwnership } from "../authoring/runtime/operator.ts";
import type { View } from "../composition/ghost.ts";
import { OrderEditor, type OrderEditorProps } from "../composition/order-editor.ts";
import { channel } from "../composition/runtime/channel.ts";
import { installLocal, LocalTrial } from "../composition/runtime/fixture.ts";
import { orderEditor } from "../composition/ui/editor.ts";
import { bindings, renderField } from "../composition/ui/host.tsx";
import type { ImportRecords } from "./candidate";
import { router } from "./router";

export { RetiredLookup } from "./router";

class Editors extends LocalTrial<View<OrderEditorProps>> {
  make = () => {
    this.created++;
    return {
      implementation: orderEditor(renderField),
      dispose: () => {
        this.disposed++;
      },
    };
  };
}

async function editors(signal: AbortSignal) {
  const trial = new Editors(channel(OrderEditor.implementation));
  const { runtime, acquire } = await installLocal(trial, "browser", versionOwnership);
  let lease: Awaited<ReturnType<typeof acquire>> | undefined;
  const ui = bindings(async (ref) => {
    lease = await acquire(ref, fromAbortSignal(signal));
    return lease;
  });
  return {
    runtime,
    OrderEditor: ui.OrderEditor,
    lease: () => lease,
    counts: () => [trial.loads, trial.starts, trial.calls, trial.created, trial.disposed, trial.stops, trial.failures],
  };
}

export async function start(digest: string, load: ImportRecords) {
  const controller = new AbortController();
  const active = fromAbortSignal(controller.signal);
  const trace: string[] = [];
  const extensions = definition.extensions.filter(({ id }) => id === "warmup");
  const contributions = definition.contributions.filter(({ id }) => id === "details");
  const runtime = await install({ ...definition, extensions, contributions }, artifacts, trace);
  const host = workspace(runtime);
  const records = router(active, trace, load);
  try {
    const metadata = host.list().find((item) => item.kind === "ghost:view" && item.id === "details")?.metadata;
    if (!object(metadata) || typeof metadata.title !== "string") throw Error("Missing customer title");
    if (!(await runtime.startup()).success) throw Error("Startup failed");
    await records.schedule(digest);
    const initial = await records.lookup("1");
    const editor = await editors(controller.signal);
    return {
      runtime,
      versionOwnership,
      trace,
      editor,
      records,
      screen: { title: metadata.title, initial, lookup: records.lookup, OrderEditor: editor.OrderEditor },
      async close() {
        controller.abort();
        const results = await Promise.all([host.close(), records.close(), editor.runtime.shutdown()]);
        if (!results.every((result) => result.success)) throw Error("Shutdown failed");
      },
    };
  } catch (error) {
    controller.abort();
    await Promise.all([host.close(), records.close()]);
    throw error;
  }
}
