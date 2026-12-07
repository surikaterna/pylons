import { startFixture } from "../apps/fixture-server/main.js";
import { get } from "./demo-assert.js";
import { ownServer, type ServerClient, within } from "./demo-server.js";

const metadataReadMilliseconds = 60000;
const tenants: readonly ("a" | "b")[] = ["a", "b"];

class StartupFailure extends Error {}

async function startupCommand(server: ServerClient, signal: AbortSignal, stage: string, command: Record<string, unknown>): Promise<unknown> {
  try {
    signal.throwIfAborted();
    return await within(signal, server.command(command, signal));
  } catch {
    throw new StartupFailure(stage);
  }
}

async function bootstrap(server: ServerClient, signal: AbortSignal): Promise<void> {
  for (const tenant of tenants) {
    const discovery = `tenant ${tenant} discovery`;
    const receipt = await startupCommand(server, signal, discovery, { op: "discover", tenant });
    if (get(get(receipt, "result"), "success") !== true) throw new StartupFailure(discovery);
    const metadata = get(receipt, "metadata");
    const catalog = get(receipt, "catalog");
    if (!Array.isArray(metadata) || !Array.isArray(catalog) || catalog.length !== metadata.length || !catalog.every((ok) => ok === true)) {
      throw new StartupFailure(`tenant ${tenant} catalog`);
    }
  }
  for (const tenant of tenants) {
    const stage = `tenant ${tenant} security startup`;
    const result = await startupCommand(server, signal, stage, { op: "security", tenant, ready: true });
    if (get(result, "success") !== true) throw new StartupFailure(stage);
  }
}

async function smokeValidation(server: ServerClient, signal: AbortSignal): Promise<void> {
  for (const tenant of tenants) {
    const stage = `tenant ${tenant} smoke validation`;
    const result = await startupCommand(server, signal, stage, { op: "validate", token: `${tenant}-alice`, document: { title: "four" } });
    if (get(result, "code") !== (tenant === "a" ? 0 : 1)) throw new StartupFailure(stage);
  }
}

async function closeServer(owned: ReturnType<typeof ownServer>, server?: ServerClient): Promise<void> {
  let stopped: unknown;
  let completion: unknown;
  try {
    if (server) {
      const deadline = AbortSignal.timeout(2000);
      stopped = await within(deadline, server.command({ op: "shutdown" }, deadline));
    }
  } finally {
    completion = await owned.close();
  }
  console.log(JSON.stringify({ stopped, completion }));
}

async function run(smoke: boolean, stop: AbortSignal): Promise<void> {
  let fixture: Awaited<ReturnType<typeof startFixture>> | undefined;
  let server: ServerClient | undefined;
  let owned: ReturnType<typeof ownServer> | undefined;
  let ready = false;
  let stage = "fixture launch";
  try {
    stop.throwIfAborted();
    fixture = await startFixture(smoke ? 0 : 4040, metadataReadMilliseconds);
    stop.throwIfAborted();
    stage = "server launch";
    owned = ownServer(fixture.origin, { kind: "interactive" }, true);
    server = await within(AbortSignal.any([stop, AbortSignal.timeout(3000)]), owned.ready);
    await bootstrap(server, stop);
    stop.throwIfAborted();
    stage = "server readiness publication";
    await within(AbortSignal.any([stop, AbortSignal.timeout(2000)]), owned.publish());
    if (smoke) await smokeValidation(server, stop);
    stop.throwIfAborted();
    ready = true;
    console.log(JSON.stringify({ browser: new URL("browser", fixture.origin).href, server: server.url, cliOrigin: fixture.origin, metadataReadMilliseconds }));
    if (!smoke) await within(stop, new Promise(() => {}));
  } catch (error) {
    if (stop.aborted) {
      if (!ready) {
        console.error(`demo-startup-interrupted: ${stop.reason}`);
        process.exitCode = stop.reason === "SIGINT" ? 130 : 143;
      }
    } else {
      console.error(`demo-startup-failed: ${error instanceof StartupFailure ? error.message : stage}`);
      process.exitCode = 2;
    }
  } finally {
    try {
      if (owned) await closeServer(owned, server);
    } finally {
      await fixture?.stop();
    }
  }
}

const stop = new AbortController();
const interrupt = () => stop.abort("SIGINT");
const terminate = () => stop.abort("SIGTERM");
process.on("SIGINT", interrupt);
process.on("SIGTERM", terminate);
try {
  await run(process.argv.includes("--smoke"), stop.signal);
} catch {
  console.error("demo-cleanup-failed");
  process.exitCode = 2;
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", terminate);
}
// Ownership is resolved above; an interrupted waiter cannot keep the launcher alive.
if (stop.signal.aborted && process.exitCode) process.exit(process.exitCode);
