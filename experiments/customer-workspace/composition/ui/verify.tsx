import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderEditor, type OrderEditorProps } from "../order-editor.ts";
import { orderEditor } from "./editor.ts";
import { renderField } from "./host.tsx";
import { type Acquire, session } from "./session.ts";
import { vanilla } from "./vanilla.ts";

function assert(ok: boolean) {
  if (!ok) throw Error("UI assertion failed");
}

function rejects(action: () => void) {
  try {
    action();
  } catch {
    return;
  }
  throw Error("Expected rejection");
}

const edits: string[] = [];
const draft: OrderEditorProps = { orderId: "42", value: "A&B", onChange: (value) => edits.push(value) };
const editor = orderEditor(renderField);
const output = editor(draft);
if (!isValidElement(output)) throw Error("Missing field");
const html = renderToStaticMarkup(output);
assert(html.startsWith("<label") && html.includes(">Order 42<input") && html.endsWith("</label>"));
assert(html.includes('value="A&amp;B"') && html.includes("--field-text"));

let acquisitions = 0;
let releases = 0;
const listeners: OrderEditorProps["onChange"][] = [];
const acquire: Acquire = async (target) => {
  assert(target === OrderEditor.implementation);
  acquisitions++;
  return {
    active: () => true,
    onWithdraw() {},
    async use(consume) {
      return consume(
        orderEditor(({ onChange, value }) => {
          listeners.push(onChange);
          return value;
        }),
      );
    },
    dispose: () => releases++,
  };
};
const frames: unknown[] = [];
const errors: unknown[] = [];
const start = () =>
  session(
    acquire,
    (frame) => frames.push(frame),
    (error) => errors.push(error),
    () => {},
  );
const invalid = { ...draft, orderId: " " };
await start().update(invalid);
assert(errors.length === 1 && acquisitions === 0);
const active = start();
await active.update(draft);
listeners[0]?.("first");
await Promise.all([active.update(draft), active.update({ ...draft, value: "latest" })]);
listeners[0]?.("old");
listeners[1]?.("second");
active.dispose();
active.dispose();
listeners[1]?.("late");
const closing = start();
const pending = closing.update(draft);
closing.dispose();
await pending;
assert(acquisitions === 2 && releases === 2 && errors.length === 1);
assert(frames.join() === "A&B,latest" && edits.join() === "first,second");

async function reentrantAcquire(mode: "dispose" | "update" | "throw") {
  const before = { acquisitions, releases, listeners: listeners.length };
  const published: unknown[] = [];
  const failures: unknown[] = [];
  const changes: string[] = [];
  const failure = Error("Synchronous acquisition failure");
  let attempts = 0;
  let nested: Promise<void> | undefined;
  const instance = session(
    (target) => {
      attempts++;
      if (mode === "dispose") instance.dispose();
      else if (attempts === 1) {
        nested = instance.update({ ...draft, value: "new", onChange: (value) => changes.push(value) });
      }
      if (mode === "throw") throw failure;
      return acquire(target);
    },
    (frame) => published.push(frame),
    (error) => failures.push(error),
    () => {},
  );
  await instance.update(draft);
  await nested;
  const rendered = listeners.slice(before.listeners);
  for (const listener of rendered) listener("live");
  instance.dispose();
  instance.dispose();
  await Promise.resolve();
  for (const listener of rendered) listener("late");
  const expected = mode === "throw" ? 0 : 1;
  assert(attempts === 1 && acquisitions - before.acquisitions === expected && releases - before.releases === expected);
  assert(failures.length === 1 - expected && (expected === 1 || failures[0] === failure));
  assert(rendered.length === (mode === "update" ? 1 : 0));
  assert(published.join() === (mode === "update" ? "new" : ""));
  assert(changes.join() === (mode === "update" ? "live" : "") && edits.join() === "first,second");
}

await reentrantAcquire("dispose");
await reentrantAcquire("update");
await reentrantAcquire("throw");

let rejectedRelease = 0;
const stale = session(
  async () => ({
    active: () => true,
    onWithdraw() {},
    async use(consume) {
      await consume(editor);
      throw Error("Rejected after render");
    },
    dispose: () => rejectedRelease++,
  }),
  (frame) => frames.push(frame),
  (error) => errors.push(error),
  () => {},
);
await stale.update(draft);
assert(frames.length === 2 && errors.length === 2 && rejectedRelease === 1);

const views = vanilla(() => {
  throw Error("No DOM in C1");
});
rejects(() => views.open(OrderEditor, invalid));
rejects(() => views.open({ ...OrderEditor }, draft));
console.log("UI static markup, props and lease controls passed");
