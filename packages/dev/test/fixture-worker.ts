import assert from "node:assert/strict";
import { join } from "node:path";
import { object } from "../src/plugins.js";
import type { Publication } from "../src/session.js";
import { firstLine, until } from "./harness.js";

type Update = { name: string; source: string | null };

// Drive deterministic builds through the real worker's IPC and HTTP boundaries.
export async function startFixtureWorker(initial: Publication[], browserOrigin: string) {
  const ready = Promise.withResolvers<void>();
  const worker = Bun.spawn([process.execPath, join(import.meta.dir, "../src/serve.ts"), browserOrigin], {
    stdout: "pipe",
    stderr: "pipe",
    ipc(message: unknown, child) {
      if (message === "boot") child.send(initial);
      if (message === "ready") ready.resolve();
    },
  });
  const close = async () => {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill();
    await worker.exited;
  };
  const timeout = setTimeout(() => worker.kill(), 5000);
  try {
    const startup = await firstLine(worker.stdout, new Response(worker.stderr).text());
    await Promise.race([ready.promise, worker.exited.then(() => assert.fail("Fixture worker exited before ready"))]);
    assert(object(startup) && typeof startup.url === "string");
    const origin = startup.url;
    return {
      origin,
      close,
      exited: worker.exited,
      async publish(updates: Iterable<Update>, cursor: number) {
        for (const update of updates) worker.send(update);
        await until(async () => {
          const response = await fetch(`${origin}/catalog`, { signal: AbortSignal.timeout(1000) });
          const data: unknown = await response.json();
          return object(data) && data.cursor === cursor;
        });
      },
    };
  } catch (error) {
    await close();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
