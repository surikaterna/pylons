import type { Cancellation } from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";
import type { HostCapability, Runtime } from "@pylons/core";
import { client } from "./client.ts";
import { CustomerUpdates, watch } from "./feed.ts";
import { fixture, snapshotCapability } from "./host.ts";
import { capability, current, retire, startup } from "./provider.ts";
import { type Customers, type Rename, readRename } from "./request.ts";
import { ViewNotices } from "./signal.ts";

type Destination = "host" | "plugin";
export type Connect = (destination: Destination) => Customers;
type Authority = { caller: Runtime; lifetime: AbortSignal; grant: AbortSignal };

export class OutboundHost {
  readonly trace: string[] = [];
  private provider: Runtime | undefined;
  private readonly start = startup(this.trace, () => true);
  private record = { id: "one", name: "Original", revision: 0 };
  private stopped = false;
  private generation = new AbortController();
  readonly updates = new CustomerUpdates();
  readonly notices = new ViewNotices();
  setup?: () => Promise<void>;
  duringCall?: (cancellation: Cancellation) => Promise<void>;
  attempts = 0;
  beforeCommit?: () => Promise<void>;
  loseAck = false;

  readonly service: HostCapability = {
    capability,
    isReady: () => !this.stopped,
    provider: {
      invoke: async (input, context) => {
        this.trace.push("invoke host");
        const { name } = readRename(input);
        await this.duringCall?.(context.cancellation);
        return { success: true, data: `host/${name.trim()}` };
      },
    },
  };

  snapshot() {
    return { ...this.record };
  }

  // Only the harness drives lifecycle, serially. Never resume after ambiguous retirement.
  async install(build: "A" | "B") {
    if (this.stopped) throw Error("stopped");
    const previous = this.provider;
    this.provider = undefined;
    this.generation.abort();
    try {
      if (previous) await retire(previous);
      const artifact = fixture(build, this.trace, (signal) => this.duringCall?.(signal), true);
      this.provider = await this.start(artifact, build);
      if (!this.provider) throw Error("startup refused");
      this.generation = new AbortController();
    } catch (error) {
      this.stopped = true;
      throw error;
    }
  }

  async close() {
    this.stopped = true;
    this.generation.abort();
    await this.notices.close();
    if (this.provider) await retire(this.provider);
  }

  bindNotice(authority: Authority) {
    const scope = AbortSignal.any([authority.lifetime, authority.grant]);
    return this.notices.bind(authority.caller, scope, () => this.checkCaller(authority));
  }

  bind(authority: Authority): Connect {
    const cancellation = fromAbortSignal(AbortSignal.any([authority.lifetime, authority.grant]));
    const route = (destination: Destination) =>
      client({
        renameCustomer: (input) => this.rename(destination, authority, cancellation, readRename(input)),
      });
    const host = route("host");
    const plugin = route("plugin");
    return (destination) => {
      if (destination === "host") return host;
      if (destination === "plugin") return plugin;
      throw Error("unsupported destination");
    };
  }

  bindFeed(authority: Authority) {
    return () => {
      this.checkCaller(authority);
      const runtime = this.provider;
      const generation = runtime && current(runtime);
      if (!runtime || !generation?.appliedRevision) throw Error("not ready");
      const check = () => {
        this.checkCaller(authority);
        const live = current(runtime);
        if (runtime !== this.provider || live?.generationId !== generation.generationId || live.appliedRevision !== generation.appliedRevision) {
          throw Error("retired");
        }
      };
      const scope = AbortSignal.any([authority.lifetime, authority.grant, this.generation.signal]);
      const open = async (signal: AbortSignal) => {
        await this.setup?.();
        return this.updates.subscribe(async () => {
          check();
          const value = this.snapshot();
          const result = await runtime.invoke(snapshotCapability, value.id, { cancellation: fromAbortSignal(signal) });
          if (!result.success || result.data !== true) throw Error("snapshot denied");
          return Object.freeze(value);
        });
      };
      return watch(scope, open, check);
    };
  }

  private checkCaller({ caller, lifetime, grant }: Authority) {
    if (this.stopped) throw Error("stopped");
    if (lifetime.aborted || caller.snapshots()[0]?.state !== "ready") throw Error("disposed");
    if (grant.aborted) throw Error("revoked");
  }

  private authorize(authority: Authority, request: Rename) {
    this.checkCaller(authority);
    if (request.id !== this.record.id || request.expectedRevision !== this.record.revision) throw Error("conflict");
  }

  private async rename(destination: Destination, authority: Authority, cancellation: Cancellation, request: Rename) {
    this.attempts++;
    this.authorize(authority, request);
    const runtime = destination === "host" ? authority.caller : this.provider;
    if (!runtime) throw Error("not ready");
    const generation = current(runtime);
    if (destination === "plugin" && !generation?.appliedRevision) throw Error("not ready");
    const result = await runtime.invoke(capability, request, { cancellation });
    if (!result.success) throw Error(`guard: ${result.error.code}`);
    const name = result.data;
    if (typeof name !== "string" || !name) throw Error("invalid proposal");
    await this.beforeCommit?.();

    this.authorize(authority, request);
    if (destination === "plugin") {
      const live = current(runtime);
      if (this.provider !== runtime || !live || generation?.generationId !== live.generationId || generation.appliedRevision !== live.appliedRevision) {
        throw Error("retired");
      }
    }
    const revision = this.record.revision + 1;
    this.record = { id: request.id, name, revision };
    this.updates.publish();
    if (this.loseAck) throw Error("lost acknowledgement");
    return { revision };
  }
}
