import type { ArtifactBinding, ArtifactLoader, PluginFactory } from "@pylons/contracts";
import { openCall } from "../fixture-context.js";
import { isTitleInput, isTitleOutput } from "../title-contract.js";
import type { Command, Invocation, Prepare, Reply } from "./bridge.js";
import { inspectionBudget } from "./debug-session.js";
import { frameHost } from "./frame-host.js";
import { record } from "./peer.js";

function isFactory(value: unknown): value is PluginFactory {
  return record(value) && typeof value.activate === "function";
}

function frameLoader(binding: ArtifactBinding, initial: ArrayBuffer): ArtifactLoader {
  let bytes: ArrayBuffer | undefined = initial;
  return {
    async load(request) {
      if (request.cancellation.cancelled) return { success: false, error: { code: "cancelled" } };
      if (!bytes || !matchesBinding(request.binding, binding)) {
        return { success: false, error: { code: "denied" } };
      }
      // The parent transferred the buffer itself, not a URL or a rewritten string.
      const url = URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }));
      bytes = undefined;
      try {
        const module: unknown = await import(url);
        const factory = record(module) ? module.factory : undefined;
        if (!isFactory(factory)) return { success: false, error: { code: "invalid-factory" } };
        return { success: true, data: factory };
      } finally {
        URL.revokeObjectURL(url);
      }
    },
  };
}

function matchesBinding(actual: ArtifactBinding, expected: ArtifactBinding) {
  return (
    actual.locator === expected.locator &&
    actual.artifactVersion === expected.artifactVersion &&
    actual.extensionId === expected.extensionId &&
    actual.artifactKey === expected.artifactKey &&
    actual.loaderId === expected.loaderId &&
    actual.integrity.algorithm === expected.integrity.algorithm &&
    actual.integrity.digest === expected.integrity.digest
  );
}

type Host = ReturnType<typeof frameHost>;

class FrameBridge {
  private host: Host | undefined;
  private provider: ReturnType<Host["provider"]>;
  private expiresAt = 0;
  private preparing = false;
  private closed = false;

  constructor(private readonly port: MessagePort) {
    port.onmessage = ({ data }: MessageEvent<Command>) => {
      void this.run(data).catch(() => this.reply({ kind: "failed", id: data.id, code: "load-failed" }));
    };
  }

  private reply(value: Reply) {
    this.port.postMessage(value);
  }

  private async prepare(id: number, data: Prepare) {
    if (this.preparing || this.closed) return;
    this.preparing = true;
    this.expiresAt = data.expiresAt;
    if (Date.now() >= this.expiresAt) return this.reply({ kind: "expired", id });
    let failure: "load-failed" | "activation-failed" = "activation-failed";
    const loader = frameLoader(data.binding, data.bytes);
    const host = frameHost(data, loader, () => {
      failure = "load-failed";
    });
    this.host = host;
    const refresh = await host.runtime.refresh();
    if (this.closed) return;
    const provider = refresh.success && host.provider();
    if (provider && (await host.runtime.demand(provider, openCall)).success && !this.closed) {
      this.provider = provider;
      this.reply({ kind: "ready", id });
    } else this.reply({ kind: "failed", id, code: failure });
  }

  private async invoke(id: number, title: string) {
    if (this.closed || !this.host || !this.provider || !isTitleInput(title)) return;
    if (Date.now() >= this.expiresAt) return this.reply({ kind: "expired", id });
    const deadline = Date.now() + inspectionBudget;
    const { runtime, session } = this.host;
    const result = await runtime.invoke(this.provider, title, session.invocation());
    if (this.closed) return;
    if (Date.now() >= this.expiresAt) return this.reply({ kind: "expired", id });
    // A resumed synchronous function may settle before the overdue Core timer runs.
    if (Date.now() >= deadline) return this.reply({ kind: "timeout", id });
    const outcome: Invocation = result.success && !isTitleOutput(result.data) ? { success: false, error: { code: "provider-failed" } } : result;
    this.reply({ kind: "invoked", id, outcome });
  }

  private async run(command: Command) {
    const { id } = command;
    if (command.kind === "close") {
      this.closed = true;
      const result = await this.host?.runtime.shutdown();
      this.reply(result?.success === false ? { kind: "failed", id, code: result.error.code } : { kind: "closed", id });
      this.port.onmessage = null;
      this.port.close();
    } else if (command.kind === "prepare") {
      await this.prepare(id, command.data);
    } else await this.invoke(id, command.title);
  }
}

function attach(event: MessageEvent) {
  const [port] = event.ports;
  if (event.source !== parent || event.data !== "title-dev-connect" || !port) return;
  window.removeEventListener("message", attach);
  new FrameBridge(port);
}

window.addEventListener("message", attach);
