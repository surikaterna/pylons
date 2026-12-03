import { createVersionOwnership } from "@pylons/core";
import { connectTitleHost } from "./catalog-client.js";
import { dispatchTitle } from "./dispatch.js";
import { localContext, type localSession } from "./fixture-context.js";
import { grantIsCurrent } from "./grant.js";
import { type PresentedAction, sameAction, type TitleAction } from "./title-actions.js";

type Host = Awaited<ReturnType<typeof connectTitleHost>>;
type Dispatch = Awaited<ReturnType<typeof dispatchTitle>>;

interface View {
  publish(actions: readonly PresentedAction[], status: string): void;
  result(text: string): void;
  note(text: string): void;
  loads(attempts: number): void;
}

const unavailable = "Could not read a current title catalog. Use Refresh title actions to try again.";
const denied: Dispatch = { ok: false, phase: "authorization", code: "denied" };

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
  private readonly owner = createVersionOwnership();
  private current: Host | undefined;
  private pending: AbortController | undefined;
  private retired = Promise.resolve();
  private priorAttempts = 0;

  constructor(
    private readonly session: ReturnType<typeof localSession>,
    private readonly view: View,
  ) {}

  private retire() {
    const host = this.current;
    if (!host) return;
    this.current = undefined;
    this.priorAttempts += host.loadAttempts();
    this.retired = host.runtime.shutdown().then(() => {});
  }

  private async acquire(signal: AbortSignal) {
    if (this.current && grantIsCurrent(this.current.expiresAt)) return this.current;
    this.retire();
    await this.retired;
    signal.throwIfAborted();
    const host = await connectTitleHost(this.session, this.owner, signal, this.view.note);
    if (signal.aborted || !grantIsCurrent(host.expiresAt)) {
      await host.runtime.shutdown();
      throw new Error("The title session is no longer current");
    }
    this.current = host;
    this.view.publish(host.actions, host.actions.length ? "Title action discovery complete." : "No supported title actions were discovered.");
    return host;
  }

  private async operate(run: (signal: AbortSignal) => Promise<void>) {
    if (this.pending) return;
    const operation = new AbortController();
    this.pending = operation;
    try {
      await run(operation.signal);
    } finally {
      this.view.loads(this.priorAttempts + (this.current?.loadAttempts() ?? 0));
      this.pending = undefined;
    }
  }

  private async checkedHost(signal: AbortSignal) {
    try {
      return await this.acquire(signal);
    } catch {
      if (!signal.aborted) this.view.publish([], unavailable);
      return undefined;
    }
  }

  dispatch(selected: PresentedAction, input: string) {
    return this.operate(async (signal) => {
      const { session, view } = this;
      const invocation = session.invocation();
      view.result("");
      if (!session.canRun(localContext, invocation)) return showResult(view, selected, denied);
      const host = await this.checkedHost(signal);
      if (signal.aborted) return;
      if (!host || !grantIsCurrent(host.expiresAt)) {
        view.result("Action unavailable: the current title action catalog could not be checked.");
        return;
      }
      const action = host.actions.find((candidate) => sameAction(candidate, selected));
      if (!action) {
        view.result("Action unavailable: the selected title action changed or is no longer approved. Choose an action again from the refreshed menu.");
        return;
      }
      try {
        const outcome = await dispatchTitle(host.runtime, session, action, input, invocation);
        if (!signal.aborted) showResult(view, action, outcome);
      } catch {
        if (!signal.aborted) view.result("The title action could not complete.");
      }
    });
  }

  refresh() {
    return this.operate(async (signal) => {
      this.view.result("");
      this.retire();
      await this.checkedHost(signal);
    });
  }

  park() {
    this.pending?.abort();
    this.retire();
  }
}
