import { createEditorHost } from "./editor-host.js";
import { EditorSession } from "./editor-session.js";
import { localSession } from "./fixture-context.js";
import type { PresentedAction } from "./title-actions.js";
import { titleAction } from "./title-contract.js";

function actionButton(action: PresentedAction, run: (action: PresentedAction) => void) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = action.label;
  button.addEventListener("click", () => run(action));
  item.append(button);
  return { action, item, button };
}

function actionList(list: HTMLElement, refresh: HTMLButtonElement, run: (action: PresentedAction) => void) {
  let entries: ReturnType<typeof actionButton>[] = [];
  return (actions: readonly PresentedAction[]) => {
    const focused = entries.find(({ button }) => button === document.activeElement);
    const next = actions.map((action) => {
      const entry = entries.find((previous) => previous.action === action) ?? actionButton(action, run);
      entry.button.textContent = action.label;
      return entry;
    });
    if (next.length !== entries.length || next.some((entry, index) => entry !== entries[index])) {
      list.replaceChildren(...next.map(({ item }) => item));
    }
    if (focused && document.activeElement !== focused.button) {
      // Do not hand keyboard focus to a different executable selection.
      (next.includes(focused) ? focused.button : refresh).focus();
    }
    entries = next;
  };
}

function noteDiagnostic(list: HTMLUListElement, text: string) {
  const item = Array.from(list.children).find((entry) => entry.textContent === text) ?? document.createElement("li");
  item.textContent = text;
  // Keep the most recent distinct diagnostics without a separate history.
  list.append(item);
  if (list.childElementCount > 32) list.firstElementChild?.remove();
}

async function showTitleActions() {
  const title = document.querySelector<HTMLInputElement>("#title");
  const role = document.querySelector<HTMLSelectElement>("#role");
  const actions = document.querySelector<HTMLElement>("#actions");
  const refresh = document.querySelector<HTMLButtonElement>("#refresh-actions");
  const revoke = document.querySelector<HTMLButtonElement>("#revoke-actions");
  const diagnostics = document.querySelector<HTMLUListElement>("#diagnostics");
  const status = document.querySelector<HTMLElement>("#discovery");
  const result = document.querySelector<HTMLElement>("#action-result");
  if (!title || !role || !actions || !refresh || !revoke || !diagnostics || !status || !result) throw new Error("Missing editor markup");
  title.maxLength = titleAction.inputLimit;
  const list = actionList(actions, refresh, (action) => void editor.dispatch(action, title.value));
  const session = localSession(() => role.value);
  const note = (text: string) => noteDiagnostic(diagnostics, text);
  const editor = new EditorSession(
    session,
    {
      publish(discovered, message) {
        list(discovered);
        status.textContent = message;
      },
      result(text) {
        result.textContent = text;
      },
      note,
      loads(attempts) {
        diagnostics.dataset.loadAttempts = String(attempts);
      },
    },
    createEditorHost(location.origin, note),
  );
  refresh.addEventListener("click", () => void editor.refresh());
  revoke.addEventListener("click", () => editor.revoke());
  role.addEventListener("change", () => editor.roleChanged());
  window.addEventListener("pagehide", ({ persisted }) => {
    // Keep the applied plan in BFCache, but don't admit a read started before navigation.
    if (persisted) editor.cancelRefresh();
    else editor.close();
  });
  await editor.refresh();
}

await showTitleActions();
