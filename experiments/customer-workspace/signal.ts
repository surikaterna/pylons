import type { Cancellation } from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";
import type { HostCapability, Runtime } from "@pylons/core";
import { createClientFactory } from "@scompr/client";
import { createContractToken, type ITransport } from "@scompr/core";

interface Notices {
  customerViewed(id: string): Promise<void>;
}

const token = createContractToken<Notices>("notices");
const capability = { capabilityId: "customer-viewed", contractVersion: "1" };

// One local notification slot. No queue, replay or durable delivery.
export class ViewNotices {
  private readonly closed = new AbortController();
  private accept: (() => void) | undefined;
  private pending: Promise<void> | undefined;
  readonly events: string[] = [];
  allowed = true;
  handle?: (signal: Cancellation) => Promise<void>;

  readonly service: HostCapability = {
    capability,
    isReady: () => this.allowed && !this.closed.signal.aborted,
    provider: {
      invoke: async (id, context) => {
        if (id !== "one" || !this.accept) throw Error("unexpected notice");
        this.events.push("entered");
        this.accept();
        await this.handle?.(context.cancellation);
        return { success: true, data: null };
      },
    },
  };

  bind(caller: Runtime, scope: AbortSignal, check: () => void) {
    const lifetime = AbortSignal.any([scope, this.closed.signal]);
    const transport: ITransport = {
      registerRoutes() {
        throw Error("fixed signal route");
      },
      close() {},
      invoke: async (route, payload, options) => {
        if (route !== `${token.name}.customerViewed` || payload !== "one" || options !== undefined) throw Error("invalid notice");
        check();
        if (this.pending) throw Error("busy");
        const accepted = Promise.withResolvers<void>();
        this.accept = accepted.resolve;
        this.pending = this.observe(caller, lifetime, check, accepted.reject);
        return accepted.promise;
      },
    };
    const proxy = createClientFactory()<Notices>(transport, token);
    return async (id: string) => await proxy.customerViewed(id);
  }

  private async observe(caller: Runtime, lifetime: AbortSignal, check: () => void, reject: (error: unknown) => void) {
    try {
      const result = await caller.invoke(capability, "one", { cancellation: fromAbortSignal(lifetime) });
      if (!result.success) throw Error(`guard: ${result.error.code}`);
      check();
      if (!this.service.isReady()) throw Error("denied");
      this.events.push("completed");
    } catch (error) {
      this.events.push(error instanceof Error ? error.message : "failed");
      // Only pre-entry failures can still reject the sender's delivery promise.
      reject(error);
    } finally {
      this.accept = undefined;
      this.pending = undefined;
    }
  }

  async drain() {
    await this.pending;
  }

  async close() {
    this.closed.abort();
    await this.drain();
  }
}
