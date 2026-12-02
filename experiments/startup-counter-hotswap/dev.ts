import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { startHost } from "./host.ts";

const node = process.env.PYLONS_INSPECTOR_NODE;
if (!node) throw new Error("set PYLONS_INSPECTOR_NODE to installed Node 26.13.0");
const source = process.env.PYLONS_COUNTER_SOURCE ?? fileURLToPath(new URL("./handler.ts", import.meta.url));

async function run(node: string) {
  const startup = new AbortController();
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  let input: ReturnType<typeof createInterface> | undefined;
  function stop(signal: NodeJS.Signals) {
    if (host) {
      input?.close();
      void host.close();
    } else {
      process.exitCode = signal === "SIGINT" ? 130 : 143;
      startup.abort();
    }
  }
  const interrupt = () => stop("SIGINT");
  const terminate = () => stop("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    host = await startHost({
      source,
      node,
      signal: startup.signal,
      debug: process.argv.includes("--inspect"),
      notice: (message) => console.log(JSON.stringify(message)),
    });
    console.log(JSON.stringify({ ...host.child, kind: "feed", hostPid: process.pid, command: "next | status | quit" }));
    input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    void host.exited.then(() => input?.close());
    for await (const line of input) {
      if (line === "quit") break;
      if (line === "status") console.log(JSON.stringify(host.snapshot()));
      if (line === "next") console.log(JSON.stringify(await host.event(host.snapshot().lastEvent + 1)));
    }
  } catch (error) {
    if (!startup.signal.aborted || error !== startup.signal.reason) throw error;
  } finally {
    try {
      await host?.close();
    } finally {
      input?.close();
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", terminate);
    }
  }
}

await run(node);
