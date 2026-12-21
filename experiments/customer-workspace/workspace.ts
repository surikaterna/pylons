import { fromAbortSignal } from "@pylons/contracts/abort";
import type { Runtime } from "@pylons/core";
import { type Artifact, capability, current, retire, startup } from "./provider.ts";
import { type Customers, type Rename, readRename } from "./request.ts";

export class GuardedWorkspace implements Customers {
  readonly trace: string[] = [];
  readonly caller = new AbortController();
  readonly grant = new AbortController();
  private readonly cancellation = fromAbortSignal(AbortSignal.any([this.caller.signal, this.grant.signal]));
  private readonly start = startup(this.trace, () => this.allowed);
  private active: Runtime | undefined;
  private changing = false;
  private stopped = false;
  private customer = { id: "one", name: "Original", revision: 0 };
  protected beforeCommit: (() => Promise<void>) | undefined;
  allowed = true;
  now = 0;

  snapshot() {
    return { ...this.customer };
  }

  async install(artifact: Artifact) {
    await this.change(artifact);
  }

  private async detach() {
    const previous = this.active;
    this.active = undefined;
    if (previous) await retire(previous);
  }

  protected async change(artifact: Artifact, serialRevision?: string) {
    if (this.stopped || this.changing) throw Error("lifecycle unavailable");
    this.changing = true;
    let staged: Runtime | undefined;
    try {
      if (serialRevision) await this.detach();
      staged = await this.start(artifact, serialRevision);
      if (staged) {
        await this.detach();
        this.active = staged;
      }
    } catch (error) {
      this.stopped = true;
      await this.detach();
      if (staged) await retire(staged);
      throw error;
    } finally {
      this.changing = false;
    }
    if (!staged) throw Error("startup refused");
  }

  async close() {
    if (this.changing) throw Error("lifecycle unavailable");
    this.stopped = true;
    await this.detach();
  }

  private authorize(request: Rename) {
    if (this.caller.signal.aborted) throw Error("disposed");
    if (this.grant.signal.aborted) throw Error("revoked");
    if (this.now >= 100) throw Error("expired");
    if (request.id !== this.customer.id || request.expectedRevision !== this.customer.revision) throw Error("conflict");
  }

  async renameCustomer(input: Rename) {
    const request = readRename(input);
    this.authorize(request);
    const runtime = this.active;
    const generation = runtime && current(runtime);
    if (!runtime || !generation?.appliedRevision) throw Error("not ready");
    const hold = this.beforeCommit;
    this.beforeCommit = undefined;
    const result = await runtime.invoke(capability, request, { cancellation: this.cancellation });
    if (!result.success) throw Error(`guard: ${result.error.code}`);
    const name = result.data;
    if (typeof name !== "string" || !name) throw Error("invalid proposal");
    if (hold) await hold();

    // Runtime identity disambiguates equivalent generation IDs in separate Core instances.
    const live = current(runtime);
    if (runtime !== this.active || generation.generationId !== live?.generationId || generation.appliedRevision !== live.appliedRevision) {
      throw Error("retired");
    }
    if (!this.allowed) throw Error("denied");
    this.authorize(request);
    const revision = this.customer.revision + 1;
    this.customer = { id: request.id, name, revision };
    return { revision };
  }
}
