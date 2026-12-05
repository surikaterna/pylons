import { join } from "node:path";
import { loopbackOrigin, record } from "./peer.js";

async function firstLine(stdout: ReadableStream<Uint8Array>) {
  const reader = stdout.getReader();
  try {
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) throw new Error("Producer exited before startup");
      text += decoder.decode(value, { stream: true });
      if (text.length > 32_768) throw new Error("Unexpected producer startup line");
    }
    return text.split("\n")[0] ?? "";
  } finally {
    reader.releaseLock();
  }
}

export async function startProducer(root: string, browserOrigin: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const cli = join(import.meta.dir, "../../../packages/dev/quickstart/cli.ts");
  const child = Bun.spawn([process.execPath, cli, "--root", root, "--origin", browserOrigin, "author/*"], { stdout: "pipe", stderr: "inherit" });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    if (child.exitCode === null && child.signalCode === null) child.kill();
  };
  const close = async () => {
    stop();
    await child.exited;
  };
  signal.addEventListener("abort", stop, { once: true });
  const watchdog = setTimeout(stop, 12_000);
  try {
    const startup: unknown = JSON.parse(await firstLine(child.stdout));
    signal.throwIfAborted();
    if (!record(startup) || typeof startup.url !== "string") throw new Error("Missing producer origin");
    return { origin: loopbackOrigin(startup.url), close, exited: child.exited };
  } catch (error) {
    await close();
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(watchdog);
    signal.removeEventListener("abort", stop);
  }
}
