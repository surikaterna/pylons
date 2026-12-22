import type { Cancellation } from "@pylons/contracts";
import { snapshotJson } from "../../../packages/contracts/src/snapshot.ts";
import { candidate, guard, type ImportRecords, target } from "./candidate";

type Slot = { digest: string; runtime: Awaited<ReturnType<typeof candidate>> };

export class RetiredLookup extends Error {}

export function router(active: Cancellation, trace: string[], load: ImportRecords) {
  let current: Slot | undefined;
  let queue = Promise.resolve();
  let stopped = false;
  let latest = "";
  async function retire(runtime: Slot["runtime"]) {
    try {
      if (!(await runtime.shutdown()).success) throw Error("Records retirement failed");
    } catch (error) {
      stopped = true;
      throw error;
    }
  }
  async function replace(digest: string) {
    if (stopped || active.cancelled || latest !== digest || current?.digest === digest) return;
    const runtime = await candidate(digest, trace, load);
    try {
      if (!(await runtime.demand(target, active)).success) throw Error("Records demand failed");
      if (latest !== digest) return retire(runtime);
      const old = current;
      current = undefined;
      if (old) await retire(old.runtime);
      if (active.cancelled) throw Error("Records closed");
      if (latest !== digest) return retire(runtime);
      current = { digest, runtime };
    } catch (error) {
      await retire(runtime);
      throw error;
    }
  }
  const selected = () => (stopped || active.cancelled ? undefined : current);
  return {
    lookup: dispatch(active, selected),
    digest: () => selected()?.digest,
    stopped: () => stopped,
    schedule(digest: string) {
      latest = digest;
      queue = queue.catch(() => {}).then(() => replace(digest));
      return queue;
    },
    async close() {
      await queue.catch(() => {});
      const old = current;
      current = undefined;
      return old ? old.runtime.shutdown() : { success: true };
    },
  };
}

function dispatch(active: Cancellation, selected: () => Slot | undefined) {
  return async (id: string, beforePublish?: () => Promise<void>) => {
    const slot = selected();
    const input = snapshotJson({ id });
    if (!guard.input(input)) throw Error("invalid input");
    if (!slot) throw new RetiredLookup("unavailable");
    const result = await slot.runtime.invoke(target, input, { cancellation: active });
    if (!result.success && selected() !== slot && (result.error.code === "unavailable" || result.error.code === "cancelled")) {
      throw new RetiredLookup(result.error.code);
    }
    if (!result.success) throw Error(result.error.code);
    const output = snapshotJson(result.data);
    if (!guard.output(output)) throw Error("invalid output");
    await beforePublish?.();
    if (selected() !== slot) throw new RetiredLookup("stale result");
    return output;
  };
}
