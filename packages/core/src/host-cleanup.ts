import type { Clock, Result } from "@pylons/contracts";
import { bounded } from "./boundary.js";
import { disposeSafely } from "./cancellation.js";
import type { Runtime } from "./types.js";

type Cleanup = Promise<Result<undefined, { readonly code: "cleanup-failed" | "cleanup-timeout" }>>;

async function observe(start: Runtime["shutdown"]): Promise<boolean> {
  try {
    return (await start()).success === true;
  } catch {
    return false;
  }
}

async function close(runtime: Pick<Runtime, "revoke" | "shutdown">, clock: Clock, delay: number): Cleanup {
  let finish = (_success: boolean) => {};
  const joined = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  const deadline = bounded(() => joined, clock, delay);
  // Neither fence depends on successful timer registration or the other fence.
  const revoke = observe(() => runtime.revoke());
  const shutdown = observe(() => runtime.shutdown());
  void Promise.all([revoke, shutdown]).then(([a, b]) => finish(a && b));
  const result = await deadline;
  if (result.kind === "value" && result.value) return { success: true, data: undefined };
  return { success: false, error: { code: result.kind === "timeout" ? "cleanup-timeout" : "cleanup-failed" } };
}

export function hostCleanup(runtime: Pick<Runtime, "revoke" | "shutdown">, clock: Clock, delay: number, detach: () => void) {
  let pending: Cleanup | undefined;
  function dispose(): Cleanup {
    if (pending) return pending;
    let finish = (_result: Awaited<Cleanup>) => {};
    pending = new Promise((resolve) => {
      finish = resolve;
    });
    // Publish the join before cancellation, and cancel before the scheduler can reenter.
    disposeSafely({ dispose: detach });
    void close(runtime, clock, delay).then(finish);
    return pending;
  }
  return { dispose, closed: () => pending !== undefined };
}
