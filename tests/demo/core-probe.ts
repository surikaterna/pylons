import { spyOn } from "bun:test";
import * as core from "@pylons/core";
import type { Tenant } from "../../apps/shared/domain.js";
import { DemoHost } from "../../apps/shared/host.js";

// Keep exact Core-entry witnesses without returning a Runtime from the host.
export function probeHost(scope: Tenant, ...input: ConstructorParameters<typeof DemoHost>) {
  const create = spyOn(core, "createRuntime");
  try {
    const host = new DemoHost(...input);
    const index = create.mock.calls.findIndex(([options]) => options.context.authorizationId === `demo-${scope}`);
    const options = create.mock.calls[index]?.[0];
    const result = create.mock.results[index];
    if (!options || result?.type !== "return") throw new Error("Missing constructed runtime");
    const runtime: core.Runtime = result.value;
    return { host, runtime, policy: options.policy };
  } finally {
    create.mockRestore();
  }
}
