import { fromAbortSignal } from "../../../../packages/contracts/src/abort.ts";
import { records } from "../../authoring/records.ts";
import { digest } from "../../authoring/runtime/generated.ts";
import { RetiredLookup, router } from "../../refresh/router.ts";

export class Providers {
  #trace: string[] = [];
  #held: PromiseWithResolvers<void> | undefined;
  #drained: PromiseWithResolvers<void> | undefined;
  waiting: PromiseWithResolvers<void> | undefined;
  pending = 0;
  fenced = 0;
  #count(event: string) {
    return this.#trace.filter((line) => line === `${event} customers.records`).length;
  }

  get starts() {
    return this.#count("start");
  }

  get calls() {
    return this.#count("invoke");
  }

  get active() {
    return this.starts - this.#count("stop");
  }

  get holding() {
    return !!this.#held || !!this.waiting;
  }

  hold() {
    if (this.holding) throw Error("already holding");
    this.#held = Promise.withResolvers<void>();
  }

  release() {
    if (!this.waiting) throw Error("not holding");
    this.waiting.resolve();
    this.waiting = undefined;
  }

  async drain() {
    this.#held = undefined;
    this.#drained = Promise.withResolvers<void>();
    if (this.waiting) this.release();
    if (this.pending) await this.#drained.promise;
  }

  async open() {
    const controller = new AbortController();
    const service = router(fromAbortSignal(controller.signal), this.#trace, async (url) => {
      if (url !== `/records/${digest}.js`) throw Error("unexpected provider");
      return { records };
    });
    await service.schedule(digest);
    return {
      lookup: (id: string) => this.#read(service, id),
      async close() {
        controller.abort();
        if (!(await service.close()).success) throw Error("provider shutdown failed");
      },
    };
  }

  async #read(service: ReturnType<typeof router>, id: string) {
    this.pending++;
    const gate = this.#held;
    this.#held = undefined;
    try {
      return await service.lookup(id, async () => {
        if (!gate || this.#drained) return;
        this.waiting = gate;
        await gate.promise;
      });
    } catch (error) {
      if (!(error instanceof RetiredLookup) || error.message !== "stale result") throw error;
      this.fenced++;
      return undefined;
    } finally {
      this.pending--;
      if (!this.pending) this.#drained?.resolve();
    }
  }
}
