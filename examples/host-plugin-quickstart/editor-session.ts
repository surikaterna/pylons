import { denied, dispatchTitle } from "./dispatch.js";
import type { createEditorHost } from "./editor-host.js";
import type { localSession } from "./fixture-context.js";
import { type PresentedAction, sameAction, type TitleAction } from "./title-actions.js";

type Dispatch = Awaited<ReturnType<typeof dispatchTitle>>;

interface View {
  publish(actions: readonly PresentedAction[], status: string): void;
  result(text: string): void;
  note(text: string): void;
  loads(attempts: number): void;
}

const unavailable = "Could not refresh the title catalog. Use Refresh title actions to try again.";

function showResult(view: View, action: TitleAction, outcome: Dispatch) {
  const { id, definition, provider } = action;
  if (outcome.ok) view.result(outcome.output);
  else if (outcome.code === "denied") view.result("Action denied: the current local role cannot run title actions.");
  else view.result(`Action failed (${outcome.phase}: ${outcome.code}). Check action diagnostics.`);
  view.note(
    `${outcome.ok ? "Invoke · success" : `${outcome.phase} · ${outcome.code}`} · ${definition.pluginId}@${definition.definitionVersion} · ${id} · ${provider.capabilityId}@${provider.contractVersion}`,
  );
}

export class EditorSession {
  private actions: readonly PresentedAction[] = [];
  private pending: { controller: AbortController; action?: PresentedAction } | undefined;
  private closed = false;
  private revoking = false;

  constructor(
    private readonly session: ReturnType<typeof localSession>,
    private readonly view: View,
    private readonly host: ReturnType<typeof createEditorHost>,
  ) {}

  private async operate(run: (signal: AbortSignal) => Promise<void>, action?: PresentedAction) {
    const previous = this.pending;
    if (this.closed || this.revoking || (previous && (action || previous.action))) return;
    const operation = { controller: new AbortController(), ...(action && { action }) };
    this.pending = operation;
    previous?.controller.abort();
    try {
      if (this.pending === operation) await run(operation.controller.signal);
    } finally {
      if (this.pending === operation) {
        this.pending = undefined;
        this.view.loads(this.host.loadAttempts());
      }
    }
  }

  dispatch(selected: PresentedAction, input: string) {
    return this.operate(async (signal) => {
      const session = this.session;
      const view = this.view;
      const invocation = session.invocation(signal);
      view.result("");
      if (!invocation || !session.isEditor()) return showResult(view, selected, denied);
      if (!this.actions.includes(selected)) {
        view.result("Action unavailable: the selected title action changed or is no longer approved. Choose an action again from the refreshed menu.");
        return;
      }
      try {
        const outcome = await dispatchTitle(this.host.runtime, session, selected, input, invocation);
        if (!signal.aborted) showResult(view, selected, outcome);
      } catch {
        if (!signal.aborted) view.result("The title action could not complete.");
      }
    }, selected);
  }

  roleChanged() {
    const call = this.pending;
    if (!call?.action || this.session.isEditor() || call.controller.signal.aborted) return;
    call.controller.abort();
    showResult(this.view, call.action, denied);
  }

  refresh() {
    return this.operate(async (signal) => {
      this.view.result("");
      try {
        const next = await this.host.refresh(signal);
        if (signal.aborted) return;
        this.actions = next.map((action) => this.actions.find((prior) => sameAction(prior, action)) ?? action);
        this.view.publish(this.actions, this.actions.length ? "Title action discovery complete." : "No supported title actions were discovered.");
      } catch {
        if (!signal.aborted) this.view.publish(this.actions, unavailable);
      }
    });
  }

  cancelRefresh() {
    const operation = this.pending;
    if (!operation || operation.action) return;
    this.pending = undefined;
    operation.controller.abort();
  }

  revoke() {
    if (this.closed || this.revoking) return;
    this.revoking = true;
    const operation = this.pending;
    this.pending = undefined;
    this.actions = [];
    try {
      const cleanup = this.host.runtime.revoke();
      operation?.controller.abort();
      if (this.closed) return;
      this.view.result("");
      if (this.closed) return;
      this.view.publish(this.actions, "Title action access revoked. Use Refresh title actions to start a new selection.");
      if (!this.closed) this.view.loads(this.host.loadAttempts());
      void cleanup.then((outcome) => {
        if (!outcome.success && !this.closed) this.view.note("Revoke · cleanup-failed");
      });
    } finally {
      this.revoking = false;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const operation = this.pending;
    this.pending = undefined;
    void this.host.runtime.shutdown();
    operation?.controller.abort();
  }
}
