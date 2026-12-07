import type { DemoHost } from "../shared/host.js";

type StatusKind = "system" | "validation" | "fixture";
interface ViewStatus {
  readonly kind: StatusKind;
  readonly message: string;
  readonly pending: boolean;
}

export class ViewRequests {
  private pending: AbortController | undefined;
  private displayed: ViewStatus = { kind: "system", message: "Loading metadata", pending: false };
  constructor(private readonly host: DemoHost) {
    host.own(() => this.close());
  }
  get status(): ViewStatus {
    return this.displayed;
  }
  show(kind: StatusKind, message: string, pending = false): ViewStatus {
    const status = { kind, message, pending };
    if (!this.host.closed) {
      this.displayed = status;
      document.getElementById("status")?.replaceChildren(message);
    }
    return status;
  }
  owns(status: ViewStatus): boolean {
    return !this.host.closed && this.displayed === status;
  }
  edited(): void {
    const { kind, pending } = this.displayed;
    if (kind === "validation" || (kind === "fixture" && pending)) this.show("system", "");
    // An intervening edit also supersedes deferred status from a metadata refresh.
    else this.displayed = { ...this.displayed };
  }
  start(): AbortController {
    const previous = this.pending;
    const request = new AbortController();
    this.pending = request;
    previous?.abort();
    return request;
  }
  current(request: AbortController): boolean {
    return !this.host.closed && this.pending === request && !request.signal.aborted;
  }
  finish(request: AbortController): void {
    if (this.pending === request) this.pending = undefined;
  }
  private close(): void {
    const pending = this.pending;
    this.pending = undefined;
    pending?.abort();
  }
}
