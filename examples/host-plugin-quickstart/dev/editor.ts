import { dispatchTitle } from "../dispatch.js";
import { localSession } from "../fixture-context.js";
import { openTitleHost } from "../host.js";
import type { TitleAction } from "../title-actions.js";
import { titleAction } from "../title-contract.js";
import { DevStop, debugSession, grantDuration, inspectionBudget } from "./debug-session.js";
import { record, trustedPeer } from "./peer.js";
import { selections } from "./selection.js";
import { approvedSlots } from "./slots.js";

function node<T extends HTMLElement>(selector: string) {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Missing editor element ${selector}`);
  return found;
}

function appendAction(menu: HTMLElement, action: TitleAction, run: () => Promise<void>, signal: AbortSignal) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = action.label;
  button.addEventListener("click", () => void run(), { signal });
  item.append(button);
  menu.append(item);
}

async function connect(signal: AbortSignal) {
  const response = await fetch("/dev/config", { signal, redirect: "error", cache: "no-store" });
  if (!response.ok) throw new Error("Could not read the local development approval.");
  const config: unknown = await response.json();
  if (!record(config) || typeof config.origin !== "string" || config.origin === location.origin) throw new Error("Missing separate local devhost.");
  const peer = trustedPeer(config.origin);
  const catalog = await peer.catalog(signal);
  const { slots, packages, approvals } = await approvedSlots(config.catalog, catalog);
  return { peer, cursor: catalog.cursor, slots, packages, approvals, origin: config.origin };
}

function bindActions(
  actions: readonly TitleAction[],
  session: ReturnType<typeof localSession>,
  runtime: Parameters<typeof dispatchTitle>[0],
  signal: AbortSignal,
) {
  const title = node<HTMLInputElement>("#title");
  const result = node("#action-result");
  const menu = node("#actions");
  title.maxLength = titleAction.inputLimit;
  let busy = false;
  for (const action of actions) {
    appendAction(
      menu,
      action,
      async () => {
        if (busy) return;
        busy = true;
        result.textContent = "Running title action. If paused in DevTools, inspect and resume.";
        try {
          const outcome = await dispatchTitle(runtime, session, action, title.value);
          if (signal.aborted) return;
          if (outcome.ok) result.textContent = outcome.output;
          else if (outcome.code === "denied") result.textContent = "Action denied: the current local role cannot run title actions.";
          else result.textContent = `Action failed (${outcome.phase}: ${outcome.code}). Check action diagnostics.`;
        } catch (error) {
          if (!signal.aborted) result.textContent = error instanceof DevStop ? error.message : "The title action could not complete.";
        } finally {
          busy = false;
        }
      },
      signal,
    );
  }
}

function grantControls(role: HTMLSelectElement, signal: AbortSignal, note: (text: string) => void, revoke: (reason: DevStop) => void) {
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const renew = document.createElement("button");
  renew.type = "button";
  renew.textContent = "Start new dev session";
  role.after(status, renew);
  const grant = debugSession((reason) => {
    revoke(reason);
    note(reason.message);
    status.textContent = reason.message;
    renew.disabled = false;
  }, signal);
  const showDeadline = () => {
    renew.disabled = true;
    const expires = new Date(grant.current().expiresAt).toLocaleTimeString();
    status.textContent = `Local debug grant (${grantDuration / 60_000} min) ends at ${expires}; up to ${inspectionBudget / 60_000} min per action.`;
  };
  renew.addEventListener(
    "click",
    () => {
      grant.renew();
      showDeadline();
    },
    { signal },
  );
  window.addEventListener(
    "focus",
    () => {
      try {
        grant.current().check();
      } catch (error) {
        if (!(error instanceof DevStop)) throw error;
      }
    },
    { signal },
  );
  showDeadline();
  return grant.current;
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
    item.textContent = text;
    notes.append(item);
  };
  try {
    const data = await connect(signal);
    const metadata = await openTitleHost(data.packages, data.approvals, {
      authority: session.authority,
      loader: () => ({
        async load() {
          throw new Error("Discovery must not load artifacts");
        },
      }),
    });
    await metadata.runtime.shutdown();
    signal.throwIfAborted();
    const grant = grantControls(role, signal, note, (reason) => void selection.revoke(reason));
    const selection = selections(data.peer, data, data.slots, session, grant, note);
    role.addEventListener("change", selection.roleChanged, { signal });
    signal.addEventListener("abort", () => void selection.close(), { once: true });
    bindActions(metadata.actions, session, selection.runtime, signal);
    note("Dev · attached to the launcher’s explicitly approved local slots.");
    status.textContent = "Title action discovery complete.";
    await selection.follow(data.cursor);
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Local dev discovery failed.";
  }
}

void show();
