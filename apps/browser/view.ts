import { DemoError, tenant, document as validDocument } from "../shared/domain.js";
import type { DemoHost } from "../shared/host.js";
import { diagnostics } from "../shared/logging.js";
import { LifecycleView } from "./lifecycle-view.js";
import { ViewRequests } from "./view-requests.js";

const startupStatus = {
  loading: "Loading metadata",
  failed: "Infrastructure failed.",
  ready: "Metadata ready; providers remain lazy.",
  "signed-out": "Signed out.",
  revoked: "Required tenant access withdrawn.",
};

export function attachView(host: DemoHost): void {
  const form = document.getElementById("validation-form");
  if (!(form instanceof HTMLFormElement)) throw new Error("demo-view-invalid");
  const controller = new AbortController();
  host.own(() => controller.abort());
  const requests = new ViewRequests(host);
  const lifecycle = new LifecycleView();
  const options = { signal: controller.signal };
  attachForm(host, form, lifecycle, requests, options);
  for (const scope of ["a", "b"] satisfies readonly ("a" | "b")[]) {
    const subscription = host.onState(scope, () => lifecycle.render(host, form));
    host.own(() => subscription.dispose());
  }
  document.getElementById("lifecycle-filter")?.addEventListener("change", () => lifecycle.render(host, form), options);
  attachDiagnostics(host, form, lifecycle, requests);
  lifecycle.render(host, form);
  attachShutdown(host, lifecycle, options);
}
function attachForm(host: DemoHost, form: HTMLFormElement, lifecycle: LifecycleView, requests: ViewRequests, options: { readonly signal: AbortSignal }): void {
  form.addEventListener(
    "input",
    (event) => {
      if (event.target instanceof HTMLInputElement) requests.edited();
    },
    options,
  );
  form.addEventListener(
    "change",
    (event) => {
      if (!(event.target instanceof HTMLSelectElement)) return;
      requests.edited();
      if (event.target.id === "tenant") lifecycle.render(host, form);
    },
    options,
  );
  form.addEventListener(
    "submit",
    (event) => {
      event.preventDefault();
      void validate(host, form, lifecycle, requests);
    },
    options,
  );
  document.getElementById("load-fixture")?.addEventListener(
    "click",
    () => {
      void loadFixture(host, form, requests);
    },
    options,
  );
  document.getElementById("refresh")?.addEventListener(
    "click",
    () => {
      void refresh(host, form, lifecycle, requests);
    },
    options,
  );
}
function attachDiagnostics(host: DemoHost, form: HTMLFormElement, lifecycle: LifecycleView, requests: ViewRequests): void {
  let startup = host.browserStartup;
  const subscription = host.onDiagnostics(() => {
    const next = host.browserStartup;
    if (next !== startup) {
      requests.show("system", startup === "signed-out" && next === "ready" ? "Security ready." : startupStatus[next]);
      startup = next;
    }
    lifecycle.render(host, form);
  });
  host.own(() => subscription.dispose());
}
function attachShutdown(host: DemoHost, lifecycle: LifecycleView, options: { readonly signal: AbortSignal }): void {
  const shutdown = () => {
    void host.shutdown().catch(() => diagnostics.write({ level: "error", code: "cleanup-failed" }));
  };
  document.getElementById("shutdown")?.addEventListener("click", shutdown, options);
  window.addEventListener("pagehide", shutdown, options);
  host.own(() => {
    const active = document.activeElement;
    const controls = document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("button, input, select");
    const restoreFocus = active?.matches("main :is(button, input, select), #lifecycle *");
    controls.forEach((control) => {
      control.disabled = true;
    });
    lifecycle.close();
    const status = document.getElementById("status");
    status?.replaceChildren("Shut down.");
    if (restoreFocus && status) {
      status.tabIndex = -1;
      status.focus();
    }
  });
}
async function validate(host: DemoHost, form: HTMLFormElement, lifecycle: LifecycleView, requests: ViewRequests): Promise<void> {
  if (!acceptsFormActions(host)) return;
  const data = new FormData(form);
  const scope = data.get("tenant");
  const user = data.get("session");
  if (!tenant(scope) || !(user === "alice" || user === "bob")) return;
  const pending = requests.show("validation", "Validating locally", true);
  const failed = "Infrastructure or authorization failed";
  try {
    const result = await host.validate(`${scope}-${user}`, { title: String(data.get("title") ?? ""), reference: String(data.get("reference") ?? "") });
    if (!requests.owns(pending)) return;
    requests.show("validation", result.code === 0 ? "Valid" : result.code === 1 ? "Invalid" : failed);
    lifecycle.render(host, form);
  } catch {
    if (requests.owns(pending)) requests.show("validation", failed);
  }
}
async function loadFixture(host: DemoHost, form: HTMLFormElement, requests: ViewRequests): Promise<void> {
  if (!acceptsFormActions(host)) return;
  const request = requests.start();
  const pending = requests.show("fixture", "Loading document fixture.", true);
  try {
    const response = await fetch("/documents/long", { signal: request.signal });
    if (!response.ok) throw new DemoError();
    const value: unknown = await response.json();
    if (!validDocument(value) || typeof value.reference !== "string") throw new DemoError();
    if (!requests.current(request) || !requests.owns(pending)) return;
    const title = form.elements.namedItem("title");
    const reference = form.elements.namedItem("reference");
    if (title instanceof HTMLInputElement) title.value = value.title;
    if (reference instanceof HTMLInputElement) reference.value = value.reference;
    requests.show("fixture", "Document fixture loaded.");
  } catch {
    if (requests.current(request) && requests.owns(pending)) requests.show("fixture", "Document fixture unavailable.");
  } finally {
    requests.finish(request);
  }
}
async function refresh(host: DemoHost, form: HTMLFormElement, lifecycle: LifecycleView, requests: ViewRequests): Promise<void> {
  if (host.closed) return;
  const scope = new FormData(form).get("tenant");
  if (!tenant(scope)) return;
  const started = host.browserStartup === "ready";
  const before = requests.status;
  const refreshed = await host.refresh(scope);
  if (!refreshed.current() || new FormData(form).get("tenant") !== scope) return;
  if (started && !before.pending && requests.owns(before)) {
    if (!refreshed.response().result.success) requests.show("system", "Metadata unavailable.");
    else if (before.message === "Metadata unavailable.") requests.show("system", "Metadata refreshed.");
  }
  lifecycle.render(host, form);
}
function acceptsFormActions(host: DemoHost): boolean {
  return !host.closed && host.browserStartup !== "signed-out" && host.browserStartup !== "revoked";
}
