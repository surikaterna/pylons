import type { Command, Prepare, Reply } from "./bridge.js";

const timeout = 8000;

function loaded(frame: HTMLIFrameElement, signal: AbortSignal) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  return new Promise<void>((resolve, reject) => {
    if (stop.aborted) {
      reject(stop.reason);
      return;
    }
    const events = new AbortController();
    frame.addEventListener(
      "load",
      () => {
        events.abort();
        resolve();
      },
      { once: true, signal: events.signal },
    );
    stop.addEventListener(
      "abort",
      () => {
        events.abort();
        reject(stop.reason);
      },
      { once: true, signal: events.signal },
    );
  });
}

function channel(frame: HTMLIFrameElement) {
  const { port1, port2 } = new MessageChannel();
  const pending = new Map<number, (reply?: Reply) => void>();
  let id = 0;
  port1.onmessage = ({ data }: MessageEvent<Reply>) => pending.get(data.id)?.(data);
  // The target has an opaque origin; address only this newly created window.
  frame.contentWindow?.postMessage("title-dev-connect", "*", [port2]);
  function send(command: Command, transfer: Transferable[], signal: AbortSignal) {
    return new Promise<Reply | undefined>((resolve) => {
      if (signal.aborted) {
        resolve(undefined);
        return;
      }
      const events = new AbortController();
      const complete = (reply?: Reply) => {
        events.abort();
        pending.delete(command.id);
        resolve(reply);
      };
      pending.set(command.id, complete);
      signal.addEventListener("abort", () => complete(), { once: true, signal: events.signal });
      try {
        port1.postMessage(command, transfer);
      } catch {
        complete();
      }
    });
  }
  return {
    prepare: (data: Prepare, signal: AbortSignal) => send({ kind: "prepare", id: ++id, data }, [data.bytes], signal),
    invoke: (title: string, signal: AbortSignal) => send({ kind: "invoke", id: ++id, title }, [], signal),
    async retire() {
      const reply = await send({ kind: "close", id: ++id }, [], AbortSignal.timeout(2500));
      for (const complete of pending.values()) complete();
      port1.onmessage = null;
      port1.close();
      frame.remove();
      return reply?.kind === "closed";
    },
  };
}

export async function prepareRealm(data: Prepare, signal: AbortSignal) {
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.sandbox.add("allow-scripts");
  frame.title = "Local title action runtime";
  frame.src = "/dev/realm";
  frame.dataset.build = data.binding.artifactVersion;
  const ready = loaded(frame, signal);
  document.body.append(frame);
  try {
    await ready;
    signal.throwIfAborted();
  } catch (error) {
    frame.remove();
    throw error;
  }
  const port = channel(frame);
  const result = await port.prepare(data, AbortSignal.any([signal, AbortSignal.timeout(timeout)]));
  if (result?.kind === "ready" && !signal.aborted) return port;
  await port.retire();
  throw new Error(result?.kind === "failed" ? result.code : "activation-failed");
}
