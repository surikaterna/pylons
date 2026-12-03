import { createBrowserLoader } from "@pylons/loader-mf/browser";
import { dispatchTitle } from "./dispatch.js";
import { localSession } from "./fixture-context.js";
import { openTitleHost } from "./host.js";
import { localLoaderOptions } from "./mf-release.js";
import { catalogPath, composeCatalog } from "./operator-catalog.js";
import type { TitleAction } from "./title-actions.js";
import { titleAction } from "./title-contract.js";

type Note = (text: string) => void;

async function connectHost(session: ReturnType<typeof localSession>, note: Note) {
  const origin = location.origin;
  const response = await fetch(catalogPath, { redirect: "error", cache: "no-store" });
  if (!response.ok) throw new Error("Could not read the installed title catalog");
  const { packages, approvals, mappings, publishers } = await composeCatalog(origin, await response.json());
  return openTitleHost(packages, approvals, {
    authority: session.authority,
    didFind: ({ code, pluginId, contributionId }) => note([code, pluginId, contributionId].filter(Boolean).join(" · ")),
    loader(_definitions, sink) {
      const loader = createBrowserLoader(localLoaderOptions(origin, mappings, publishers, sink));
      return {
        async load(request) {
          const {
            definition: { identity },
            binding,
          } = request;
          const target = `${identity.pluginId}@${identity.definitionVersion} · ${binding.extensionId}/${binding.artifactKey}`;
          note(`Load · ${target} · ${binding.locator} · sha256:${binding.integrity.digest}`);
          const outcome = await loader.load(request);
          if (!outcome.success) note(`Load · ${outcome.error.code} · ${target}`);
          return outcome;
        },
      };
    },
  });
}

function actionButton(label: string, run: () => Promise<void>): HTMLLIElement {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", () => void run());
  item.append(button);
  return item;
}

async function showTitleActions() {
  const title = document.querySelector<HTMLInputElement>("#title");
  const role = document.querySelector<HTMLSelectElement>("#role");
  const actions = document.querySelector("#actions");
  const diagnostics = document.querySelector<HTMLUListElement>("#diagnostics");
  const status = document.querySelector<HTMLElement>("#discovery");
  const result = document.querySelector<HTMLElement>("#action-result");
  if (!title || !role || !actions || !diagnostics || !status || !result) throw new Error("Missing editor markup");
  title.maxLength = titleAction.inputLimit;
  const session = localSession(() => role.value);
  const note = (text: string) => {
    const item = document.createElement("li");
    item.textContent = text;
    diagnostics.append(item);
  };
  try {
    const host = await connectHost(session, note);
    const run = renderDispatch(host, session, title, result, diagnostics, note);
    actions.append(...host.actions.map((action) => actionButton(action.label, () => run(action))));
    diagnostics.dataset.loadAttempts = String(host.loadAttempts());
    status.textContent = host.actions.length ? "Title action discovery complete." : "No supported title actions were discovered.";
    window.addEventListener("pagehide", () => void host.runtime.shutdown(), { once: true });
    window.addEventListener("pageshow", ({ persisted }) => {
      if (persisted) location.reload();
    });
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Title action discovery failed.";
  }
}

function renderDispatch(
  host: Awaited<ReturnType<typeof openTitleHost>>,
  session: ReturnType<typeof localSession>,
  title: HTMLInputElement,
  result: HTMLElement,
  diagnostics: HTMLElement,
  note: Note,
) {
  let busy = false;
  return async (action: TitleAction) => {
    if (busy) return;
    busy = true;
    const { id, definition, provider } = action;
    try {
      const outcome = await dispatchTitle(host.runtime, session, action, title.value);
      if (outcome.ok) result.textContent = outcome.output;
      else if (outcome.code === "denied") result.textContent = "Action denied: the current local role cannot run title actions.";
      else result.textContent = `Action failed (${outcome.phase}: ${outcome.code}). Check action diagnostics.`;
      note(
        `${outcome.ok ? "Invoke · success" : `${outcome.phase} · ${outcome.code}`} · ${definition.pluginId}@${definition.definitionVersion} · ${id} · ${provider.capabilityId}@${provider.contractVersion}`,
      );
    } catch {
      result.textContent = "The title action could not complete.";
    } finally {
      diagnostics.dataset.loadAttempts = String(host.loadAttempts());
      busy = false;
    }
  };
}

await showTitleActions();
