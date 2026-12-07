import type { ArtifactBinding, ArtifactLoader, Cancellation, PluginFactory } from "@pylons/contracts";
import { openCall } from "../fixture-context.js";
import { isTitleInput, isTitleOutput } from "../title-contract.js";
import { type Command, type Invocation, matchesBinding, type Prepare, type Reply } from "./bridge.js";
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

function lifetimeFor(signal: AbortSignal): Cancellation {
  return {
    get cancelled() {
      return signal.aborted;
    },
    onCancel(listener) {
      const cancel = () => listener();
      signal.addEventListener("abort", cancel, { once: true });
      return { dispose: () => signal.removeEventListener("abort", cancel) };
    },
  };
}

type Host = ReturnType<typeof frameHost>;

class FrameBridge {
  private host: Host | undefined;
  private readonly scope = new AbortController();
  private preparing = false;
  private ready = false;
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
    let failure: "load-failed" | "activation-failed" = "activation-failed";
    const loader = frameLoader(data.binding, data.bytes);
    const host = frameHost(data, lifetimeFor(this.scope.signal), loader, () => {
      failure = "load-failed";
    });
    this.host = host;
    const prepared = await host.runtime.prepared;
    if (this.closed) return;
    const provider = prepared.success && host.provider;
    const demanded = provider && (await host.runtime.demand(provider, openCall)).success;
    if (this.closed) return;
    if (demanded) {
      this.ready = true;
      this.reply({ kind: "ready", id });
    } else this.reply({ kind: "failed", id, code: failure });
  }

  private async invoke(id: number, title: string) {
    if (this.closed || !this.ready || !this.host?.provider || !isTitleInput(title)) return;
    const { runtime, provider } = this.host;
    // The parent owns authorization on this private channel; the frame owns the approved provider and its lifetime.
    const result = await runtime.invoke(provider, title, { cancellation: lifetimeFor(this.scope.signal) });
    if (this.closed) return;
    const outcome: Invocation = result.success && !isTitleOutput(result.data) ? { success: false, error: { code: "provider-failed" } } : result;
    this.reply({ kind: "invoked", id, outcome });
  }

  private async run(command: Command) {
    const { id } = command;
    if (command.kind === "close") {
      this.closed = true;
      this.scope.abort();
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
