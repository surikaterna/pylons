import { diagnosticView, eventLine } from "../shared/diagnostic-view.js";
import { type Tenant, tenants } from "../shared/domain.js";
import type { DemoHost } from "../shared/host.js";
import { LifecycleLabels, type LifecycleRow } from "./lifecycle-model.js";

interface Card {
  readonly article: HTMLElement;
  readonly details: HTMLDetailsElement;
  readonly summary: HTMLElement;
}

export class LifecycleView {
  private readonly labels = { a: new LifecycleLabels(), b: new LifecycleLabels() };
  private cards = new Map<string, Card>();

  render(host: DemoHost, form: HTMLFormElement): void {
    if (host.closed) return;
    const target = document.getElementById("lifecycle");
    if (!target) return;
    const scope = new FormData(form).get("tenant") === "b" ? "b" : "a";
    const filter = document.getElementById("lifecycle-filter");
    const scopes: readonly Tenant[] = filter instanceof HTMLSelectElement && filter.value === "selected" ? [scope] : tenants;
    const active = document.activeElement;
    const heading = this.heading(target);
    heading.textContent = `Tenant ${scopes.length === 2 ? "A + B" : scope.toUpperCase()} · browser host`;
    const note = text(
      "p",
      "Cards show selections in the current plan for each displayed tenant. Metadata labels describe the matching definition, not readiness.",
    );
    const next = this.project(host, scopes);
    const focused = [...this.cards].find(([, previous]) => previous.summary === active);
    // Keep the fallback heading mounted through subsequent asynchronous redraws.
    while (heading.nextSibling) heading.nextSibling.remove();
    target.append(note, ...[...next.values()].map(({ article }) => article));
    if (next.size === 0) target.append(text("p", "No current selections for the displayed tenants."));
    this.diagnostics(host, scopes, target);
    this.cards = next;
    if (focused) {
      const retained = next.get(focused[0]);
      if (retained) retained.summary.focus({ preventScroll: true });
      else heading.focus();
    }
  }

  close(): void {
    this.cards.clear();
    for (const tenant of tenants) this.labels[tenant].clear();
    document.getElementById("lifecycle")?.replaceChildren();
  }

  private heading(target: HTMLElement): HTMLElement {
    const current = target.firstElementChild;
    if (current instanceof HTMLHeadingElement) return current;
    const heading = document.createElement("h3");
    heading.tabIndex = -1;
    target.replaceChildren(heading);
    return heading;
  }

  private project(host: DemoHost, scopes: readonly Tenant[]): Map<string, Card> {
    const next = new Map<string, Card>();
    for (const tenant of tenants) {
      const { snapshots, metadata } = host.describe(tenant);
      for (const row of this.labels[tenant].project(snapshots, metadata)) {
        if (!scopes.includes(tenant)) continue;
        const key = `${tenant}:${row.generationId}`;
        const view = card(row, tenant);
        view.details.open = this.cards.get(key)?.details.open ?? false;
        next.set(key, view);
      }
    }
    return next;
  }

  private diagnostics(host: DemoHost, scopes: readonly string[], target: HTMLElement): void {
    const view = diagnosticView(host);
    target.append(
      text("h3", "Discovery / source"),
      text("p", `Host-provided security capability: ${view.security ? "ready" : "not ready"} (not a remote plugin).`),
      text("p", "Last 4 retained source outcomes per displayed tenant, in capture order. The private report retains up to 128 per stream."),
    );
    for (const scope of scopes) {
      const outcomes = view.sources.filter((entry) => entry.scope === scope);
      if (!outcomes.length) target.append(text("p", `${scope.toUpperCase()}: no source outcome observed yet.`));
      for (const entry of outcomes.slice(-4))
        target.append(
          text(
            "p",
            `${scope.toUpperCase()} ${entry.operation}: ${entry.code} · ${entry.operationId} · ${new Date(entry.at).toISOString()} · ${entry.guidance}`,
          ),
        );
    }
    target.append(
      text("h3", "Lifecycle timeline"),
      text("p", "Last 40 host events for displayed tenants, in capture order, including stops and provider withdrawals."),
    );
    const events = view.events.filter((entry) => scopes.includes(entry.scope));
    const list = document.createElement("ol");
    list.id = "lifecycle-timeline";
    list.append(...events.slice(-40).map((entry) => text("li", eventLine(entry))));
    target.append(list);
  }
}

function text<K extends keyof HTMLElementTagNameMap>(tag: K, value: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
}

function field(list: HTMLDListElement, label: string, value: string): void {
  list.append(text("dt", label), text("dd", value));
}

function card(row: LifecycleRow, tenant: Tenant): Card {
  const { snapshot } = row;
  const { generation } = snapshot;
  const article = document.createElement("article");
  article.className = "lifecycle-card";
  article.dataset.plugin = generation.definition.pluginId;
  article.dataset.state = snapshot.state;
  article.append(text("h4", `${tenant.toUpperCase()} · ${generation.definition.pluginId} · ${snapshot.state}`), text("p", row.explanation));
  article.append(
    text("p", `Declared capabilities: ${row.capabilities === undefined ? "metadata unavailable" : row.capabilities.join(", ") || "none declared"}`),
  );
  if (snapshot.failureCode) article.append(text("p", `Failure code: ${snapshot.failureCode}`));
  const details = document.createElement("details");
  const summary = text("summary", "Generation, extension and revisions");
  details.append(summary);
  const list = document.createElement("dl");
  field(list, "Definition version", generation.definition.definitionVersion);
  field(list, "Extension", snapshot.extensionId ?? "not available");
  field(list, "Generation", generation.generationId);
  field(list, "Desired revision", generation.desiredRevision);
  field(list, "Applied revision", row.appliedRevision);
  field(list, "Host scope", "browser-demo");
  field(list, "Tenant scope", tenant);
  details.append(list);
  article.append(details);
  return { article, details, summary };
}
