import { join } from "node:path";
import { object } from "../apps/shared/domain.js";
import { FoundationError } from "./policy.js";

export type ServerSupervision = { readonly kind: "interactive" } | { readonly kind: "bounded"; readonly timeoutMilliseconds: number };
export interface ServerClient {
  readonly url: string;
  command(value: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  close(): Promise<{ readonly exit: number }>;
}
function launch(origin: string, supervision: ServerSupervision, publish?: (message: unknown) => void) {
  const bounds = supervision.kind === "bounded" ? { timeout: supervision.timeoutMilliseconds } : {};
  const command = [process.execPath, join(process.cwd(), ".demo-build/hosts/server.js"), origin];
  if (publish) command.push("0", "--managed");
  return Bun.spawn(command, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    ...(publish ? { ipc: publish } : {}),
    ...bounds,
  });
}
async function startup(stream: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<unknown> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  try {
    while (!text.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) throw new FoundationError("demo-server-startup");
      text += decoder.decode(chunk.value, { stream: true });
      if (text.length > 10000) throw new FoundationError("demo-server-startup");
    }
    return JSON.parse(text.slice(0, text.indexOf("\n")));
  } finally {
    reader.releaseLock();
  }
}
async function send(url: string, value: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(new URL("__demo", url), {
    method: "POST",
    headers: { authorization: "Bearer demo-operator", "content-type": "application/json" },
    body: JSON.stringify(value),
    signal: signal ?? null,
  });
  if (!response.ok) throw new FoundationError("demo-server-command");
  return response.json();
}
export async function within<T>(signal: AbortSignal, task: Promise<T>): Promise<T> {
  const stopped = Promise.withResolvers<never>();
  const abort = () => stopped.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await Promise.race([task, stopped.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

type Child = ReturnType<typeof launch>;

async function closeChild(child: Child, errors: Promise<string>, url?: string) {
  if (!url) {
    child.kill("SIGKILL");
    return { exit: await child.exited };
  }
  const deadline = AbortSignal.timeout(2000);
  try {
    await within(deadline, send(url, { op: "exit" }, deadline));
    const exit = await within(deadline, child.exited);
    if (exit !== 0 || child.signalCode !== null || (await errors).includes("SENTINEL")) throw new FoundationError("demo-server-native-exit");
    return { exit };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await child.exited;
  }
}

export function ownServer(origin: string, supervision: ServerSupervision, managed = false) {
  const published = Promise.withResolvers<boolean>();
  const child = launch(origin, supervision, managed ? (message) => published.resolve(object(message) && message.published === true) : undefined);
  const errors = new Response(child.stderr).text();
  let url: string | undefined;
  let stopped: ReturnType<typeof closeChild> | undefined;
  const close = () => {
    stopped ??= closeChild(child, errors, url);
    return stopped;
  };
  const ready = startup(child.stdout).then((receipt): ServerClient => {
    if (!object(receipt) || typeof receipt.url !== "string") throw new FoundationError("demo-server-startup");
    const handle = receipt.url;
    url = handle;
    return { url: handle, command: (value, signal) => send(handle, value, signal), close };
  });
  return {
    ready,
    close,
    async publish() {
      child.send("publish");
      const accepted = await Promise.race([published.promise, child.exited.then(() => false)]);
      if (!accepted) throw new FoundationError("demo-server-publication");
    },
  };
}

export async function serverClient(origin: string, supervision: ServerSupervision): Promise<ServerClient> {
  const owned = ownServer(origin, supervision);
  try {
    return await within(AbortSignal.timeout(3000), owned.ready);
  } catch (error) {
    await owned.close();
    throw error;
  }
}
