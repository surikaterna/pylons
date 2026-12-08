import { serverHost } from "../shared/bootstrap-server.js";
import { bindLogging } from "../shared/logging.js";
import { handle } from "./http.js";
import { ManagedStartup } from "./managed.js";

async function main(): Promise<void> {
  bindLogging();
  const origin = process.argv[2];
  if (!origin) throw new Error("input-failed");
  const owned = process.argv[4] === "--managed";
  if (owned) {
    if (!process.send) throw new Error("managed-owner-missing");
    // The launcher handles terminal signals, including those sent to the whole process group.
    process.on("SIGINT", ignoreSignal);
    process.on("SIGTERM", ignoreSignal);
  }
  const host = await serverHost(origin, "server");
  host.initializeSecurity(true);
  const managed = owned ? new ManagedStartup(host) : undefined;
  if (managed) {
    process.on("message", (message: unknown) => {
      if (message === "publish") process.send?.({ published: managed.publish() });
    });
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: Number(process.argv[3] ?? 0),
    fetch: (request) =>
      handle(
        host,
        request,
        () => {
          setTimeout(() => {
            if (managed && process.connected) process.disconnect?.();
            void server.stop(true);
          }, 10);
        },
        managed,
      ),
    error: () => Response.json({ error: "request-failed" }, { status: 503 }),
  });
  console.log(JSON.stringify({ url: server.url.href }));
}

function ignoreSignal(): void {}

try {
  await main();
} catch {
  console.error("demo-infrastructure-failed");
  process.exitCode = 2;
}
