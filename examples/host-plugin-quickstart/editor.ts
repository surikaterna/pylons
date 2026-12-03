import { unavailable } from "./diagnostics.js";
import { inspectTitles } from "./host.js";
import { approvals, packages } from "./operator-catalog.js";
import { titleAction } from "./title-contract.js";

async function showTitleActions() {
  const title = document.querySelector<HTMLInputElement>("#title");
  const actions = document.querySelector("#actions");
  const diagnostics = document.querySelector<HTMLUListElement>("#diagnostics");
  const status = document.querySelector<HTMLElement>("#discovery");
  if (!title || !actions || !diagnostics || !status) throw new Error("Missing editor markup");
  title.maxLength = titleAction.inputLimit;

  try {
    const discovery = await inspectTitles(packages, approvals);
    actions.append(...discovery.actions.map(({ label }, index) => unavailableAction(label, `action-reason-${index}`)));
    for (const { code, pluginId, contributionId } of discovery.findings) {
      const item = document.createElement("li");
      item.textContent = [code, pluginId, contributionId].filter(Boolean).join(" · ");
      diagnostics.append(item);
    }
    diagnostics.dataset.loadAttempts = String(discovery.loadAttempts);
    if (!diagnostics.childElementCount) {
      const item = document.createElement("li");
      item.textContent = "No discovery warnings.";
      diagnostics.append(item);
    }
    status.textContent = discovery.actions.length ? "Title action discovery complete." : "No supported title actions were discovered.";
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Title action discovery failed.";
  }
}

function unavailableAction(label: string, reasonId: string): HTMLLIElement {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.disabled = true;
  button.textContent = label;
  button.setAttribute("aria-describedby", reasonId);
  const reason = document.createElement("p");
  reason.id = reasonId;
  reason.textContent = unavailable;
  item.append(button, reason);
  return item;
}

await showTitleActions();
