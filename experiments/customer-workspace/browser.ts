import { factoryFor } from "./customer.ts";
import { capability } from "./provider.ts";
import { type Customers, readRename } from "./request.ts";
import { GuardedWorkspace } from "./workspace.ts";

export async function connect(bind: (host: Customers) => Customers) {
  const host = new GuardedWorkspace();
  const locator = "memory:customer";
  // Identify the trusted, statically included factory, not a separately fetched remote.
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(factoryFor.toString()));
  const digest = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  await host.install({
    digest,
    locator,
    loader: {
      async load({ binding }) {
        if (binding.locator !== locator || binding.integrity.digest !== digest) return { success: false, error: { code: "integrity-mismatch" } };
        return { success: true, data: factoryFor(capability, readRename, host.trace) };
      },
    },
  });
  return { host, api: bind(host) };
}
