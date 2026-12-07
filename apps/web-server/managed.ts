import type { AcquisitionReceipt } from "../shared/acquisition.js";
import { object, type Tenant, tenants } from "../shared/domain.js";
import type { DemoHost } from "../shared/host.js";

function certified(receipt: AcquisitionReceipt): boolean {
  const { result, metadata, catalog } = receipt.response();
  return result.success && metadata.length === catalog.length && catalog.every((ok) => ok);
}

export class ManagedStartup {
  readonly #discovered = new Map<Tenant, AcquisitionReceipt>();
  readonly #secured = new Map<Tenant, AcquisitionReceipt>();
  #ready = false;

  constructor(private readonly host: DemoHost) {}

  get ready(): boolean {
    return this.#ready;
  }

  // Publication is available only to the spawning process, never over HTTP.
  publish(): boolean {
    if (this.host.closed) return false;
    if (this.#ready) return true;
    this.#ready = tenants.every((scope) => {
      const receipt = this.#discovered.get(scope);
      return receipt !== undefined && receipt === this.#secured.get(scope) && certified(receipt);
    });
    if (this.#ready) {
      this.#discovered.clear();
      this.#secured.clear();
    }
    return this.#ready;
  }

  async command(value: Record<string, unknown>, respond: (result: unknown) => Response): Promise<Response> {
    const scope = value.tenant === "b" ? "b" : "a";
    switch (value.op) {
      case "discover": {
        const receipt = await this.host.discover(scope);
        if (!this.#ready && receipt.current()) this.#discovered.set(scope, receipt);
        return respond(receipt.response());
      }
      case "security": {
        const receipt = this.#discovered.get(scope);
        this.#secured.delete(scope);
        return this.host.respond(value, (result) => {
          if (!this.#ready && value.ready === true && receipt?.current() && object(result) && result.success === true) this.#secured.set(scope, receipt);
          return respond(result);
        });
      }
      case "revoke":
      case "report":
      case "diagnostics":
      case "shutdown":
      case "exit":
        return this.host.respond(value, respond);
      default:
        return notReady();
    }
  }
}

export function notReady(): Response {
  return Response.json({ code: 2, error: "startup-not-ready" }, { status: 503 });
}
