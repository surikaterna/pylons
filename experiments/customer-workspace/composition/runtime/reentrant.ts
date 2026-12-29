import { deepStrictEqual, equal, ok, rejects } from "node:assert/strict";
import { fromAbortSignal } from "../../../../packages/contracts/src/abort.ts";
import type { View } from "../ghost.ts";
import { OrderEditor, type OrderEditorProps } from "../order-editor.ts";
import { session } from "../ui/session.ts";
import { channel } from "./channel.ts";
import { installLocal, LocalTrial } from "./fixture.ts";

class Replay extends LocalTrial<View<OrderEditorProps>> {
  readonly retained: OrderEditorProps[] = [];
  readonly releases: number[] = [];
  make = () => {
    const id = this.created++;
    return {
      implementation: (props: OrderEditorProps) => this.retained.push(props),
      dispose: () => {
        this.releases.push(id);
        if (this.releases.length === 1) for (const props of this.retained) props.onChange("replayed");
      },
    };
  };
}

async function reentrant(mode: "withdraw" | "revoke" | "individual" | "shared") {
  const trial = new Replay(channel(OrderEditor.implementation));
  const { runtime, acquire } = await installLocal(trial, "server");
  const changes: string[] = [];
  const failures: unknown[] = [];
  const controller = new AbortController();
  const shared = fromAbortSignal(controller.signal);
  const mount = () =>
    session(
      (ref) => acquire(ref, mode === "shared" ? shared : fromAbortSignal(new AbortController().signal)),
      () => {},
      (error) => failures.push(error),
      () => {},
    );
  const first = mount();
  const second = mount();
  const draft = (orderId: string) => ({ orderId, value: "", onChange: (text: string) => changes.push(`${orderId}:${text}`) });
  await first.update(draft("first"));
  await second.update(draft("second"));
  equal(trial.retained.length, 2);
  if (mode === "withdraw") trial.withdraw();
  else if (mode === "revoke") ok((await runtime.revoke()).success);
  else if (mode === "shared") {
    controller.abort();
    deepStrictEqual(trial.releases, [0, 1]);
  } else {
    first.dispose();
    await Promise.resolve();
    deepStrictEqual(trial.releases, [0]);
  }
  first.dispose();
  second.dispose();
  ok((await runtime.shutdown()).success);
  deepStrictEqual(trial.releases, [0, 1]);
  deepStrictEqual(changes, mode === "individual" ? ["second:replayed"] : []);
  deepStrictEqual(failures, []);
  equal(trial.failures, 0);
}

async function pendingRetirement(mode: "revoke" | "shutdown") {
  const trial = new Replay(channel(OrderEditor.implementation));
  const { runtime, acquire } = await installLocal(trial, "server");
  const changes: string[] = [];
  const failures: unknown[] = [];
  let cleared = 0;
  const first = session(
    (ref) => acquire(ref, fromAbortSignal(new AbortController().signal)),
    () => {},
    (error) => failures.push(error),
    () => cleared++,
  );
  await first.update({ orderId: "first", value: "", onChange: (text) => changes.push(text) });
  const editor = trial.retained[0];
  ok(editor);
  editor.onChange("live");
  trial.allowed = false;
  editor.onChange("denied");
  trial.allowed = true;

  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<boolean>();
  const replays: number[][] = [];
  trial.provide = async (offer, cancellation) => {
    ok(offer(trial.make));
    cancellation.onCancel(() => {
      replays.push([runtime.metadata().length, cleared, trial.releases.length]);
      editor.onChange("retiring");
      release.resolve(true);
    });
    entered.resolve();
    return release.promise;
  };
  const pending = rejects(acquire(OrderEditor.implementation, fromAbortSignal(new AbortController().signal)), /handshake failed/);
  await entered.promise;
  ok((await runtime[mode]()).success);
  await pending;
  deepStrictEqual(replays, [[0, 0, 0]]);
  deepStrictEqual(changes, ["live"]);
  deepStrictEqual(failures, []);
  deepStrictEqual(trial.releases, [0]);
  equal(cleared, 1);
  ok((await runtime.shutdown()).success);
}

await pendingRetirement("revoke");
await pendingRetirement("shutdown");
await reentrant("individual");
await reentrant("withdraw");
await reentrant("revoke");
await reentrant("shared");
console.log("RC2 two-session disposer replay controls passed");
