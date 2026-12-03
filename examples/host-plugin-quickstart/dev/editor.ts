import { dispatchTitle } from "../dispatch.js";
import { localSession } from "../fixture-context.js";
import { grantIsCurrent } from "../grant.js";
import { openTitleHost } from "../host.js";
import type { TitleAction } from "../title-actions.js";
import { titleAction } from "../title-contract.js";
import { record, trustedPeer } from "./peer.js";
import { selections } from "./selection.js";
import { approvedSlots } from "./slots.js";
import { DevStop } from "./stop.js";

function node<T extends HTMLElement>(selector: string) {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Missing editor element ${selector}`);
  return found;
}

function appendAction(menu: HTMLElement, action: TitleAction, run: (button: HTMLButtonElement) => Promise<void>, signal: AbortSignal) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = action.label;
  button.addEventListener("click", () => void run(button), { signal });
  item.append(button);
  menu.append(item);
}

async function connect(signal: AbortSignal) {
  const response = await fetch("/dev/config", { signal, redirect: "error", cache: "no-store" });
  if (!response.ok) throw new Error("Could not read the local development approval.");
  const config: unknown = await response.json();
  if (!record(config) || typeof config.origin !== "string" || config.origin === location.origin) throw new Error("Missing separate local devhost.");
  if (!grantIsCurrent(config.expiresAt)) throw new Error("The local discovery grant is no longer current.");
  const peer = trustedPeer(config.origin);
  const catalog = await peer.catalog(signal);
  const { slots, packages, approvals } = await approvedSlots(config.catalog, catalog);
  return { peer, cursor: catalog.cursor, slots, packages, approvals, origin: config.origin, operatorCatalog: config.catalog, expiresAt: config.expiresAt };
}

function bindActions(actions: readonly TitleAction[], session: ReturnType<typeof localSession>, selection: ReturnType<typeof selections>, signal: AbortSignal) {
  const title = node<HTMLInputElement>("#title");
  const result = node("#action-result");
  const menu = node("#actions");
  title.maxLength = titleAction.inputLimit;
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel title action";
  cancel.hidden = true;
  result.parentElement?.after(cancel);
  let pending: TitleAction | undefined;
  cancel.addEventListener("click", () => pending && selection.cancel(pending.provider), { signal });
  for (const action of actions) {
    appendAction(
      menu,
      action,
      async (button) => {
        if (pending) return;
        pending = action;
        cancel.hidden = false;
        result.textContent = "Running title action. If paused in DevTools, inspect and resume.";
        try {
          const outcome = await dispatchTitle(selection.runtime, session, action, title.value);
          if (signal.aborted) return;
          if (outcome.ok) result.textContent = outcome.output;
          else if (outcome.code === "denied") result.textContent = "Action denied: the current local role cannot run title actions.";
          else result.textContent = `Action failed (${outcome.phase}: ${outcome.code}). Check action diagnostics.`;
        } catch (error) {
          if (!signal.aborted) result.textContent = error instanceof DevStop ? error.message : "The title action could not complete.";
        } finally {
          pending = undefined;
          if (document.activeElement === cancel) button.focus();
          cancel.hidden = true;
        }
      },
      signal,
    );
  }
}

function pageScope() {
  const scope = new AbortController();
  window.addEventListener(
    "pagehide",
    ({ persisted }) => {
      scope.abort();
      if (persisted) window.addEventListener("pageshow", () => location.reload(), { once: true });
    },
    { once: true },
  );
  return scope.signal;
}

async function show() {
  const role = node<HTMLSelectElement>("#role");
  const session = localSession(() => role.value);
  const signal = pageScope();
  const status = node("#discovery");
  const notes = node("#diagnostics");
  const note = (text: string) => {
    const item = document.createElement("li");
    item.textContent = text.slice(0, 1000);
    notes.append(item);
    if (notes.childElementCount > 128) notes.firstElementChild?.remove();
  };
  try {
    const data = await connect(signal);
    const metadata = await openTitleHost(data.packages, data.approvals, {
      expiresAt: data.expiresAt,
      authority: session.authority,
      loader: () => ({
        async load() {
          throw new Error("Discovery must not load artifacts");
        },
      }),
    });
    await metadata.runtime.shutdown();
    signal.throwIfAborted();
    const selection = selections(data.peer, data, data.slots, session, note);
    role.addEventListener("change", selection.roleChanged, { signal });
    signal.addEventListener("abort", () => void selection.close(), { once: true });
    bindActions(metadata.actions, session, selection, signal);
    note("Dev · attached to the launcher’s explicitly approved local slots.");
    status.textContent = "Title action discovery complete.";
    await selection.follow();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Local dev discovery failed.";
  }
}

void show();
