import { createHash } from "node:crypto";
import type { Cancellation, PluginFactory } from "@pylons/contracts";
import { type Artifact, capability } from "./provider.ts";
import { readRename } from "./request.ts";
import { GuardedWorkspace } from "./workspace.ts";

type Build = "A" | "B";
type Pause = (signal: Cancellation) => Promise<void> | undefined;
export const snapshotCapability = { capabilityId: "read-customer", contractVersion: "1" };

function factory(build: Build, trace: string[], pause?: Pause, snapshots = false): PluginFactory {
  return {
    async activate(scope) {
      const registration = scope.providers.register(capability, {
        async invoke(input, context) {
          trace.push(`invoke ${build}`);
          const { name } = readRename(input);
          if (pause) await pause(context.cancellation);
          return { success: true, data: build === "A" ? name.trim() : name.trim().toUpperCase() };
        },
      });
      if (!registration.success) return { success: false, error: { code: "initialization-failed" } };
      const reader = snapshots
        ? scope.providers.register(snapshotCapability, {
            async invoke(input, context) {
              trace.push(`read ${build}`);
              if (pause) await pause(context.cancellation);
              return { success: true, data: input === "one" };
            },
          })
        : undefined;
      if (reader && !reader.success) return { success: false, error: { code: "initialization-failed" } };
      trace.push(`start ${build}`);
      return {
        success: true,
        data: {
          async cleanup() {
            registration.data.dispose();
            reader?.data.dispose();
            trace.push(`stop ${build}`);
            return { success: true, data: undefined };
          },
        },
      };
    },
  };
}

export function fixture(build: Build, trace: string[], pause?: Pause, snapshots = false): Artifact {
  const digest = createHash("sha256").update(build).digest("hex");
  return {
    ...(snapshots ? { snapshot: snapshotCapability } : {}),
    digest,
    locator: `memory:customers-${build}`,
    loader: {
      async load(request) {
        if (request.binding.integrity.digest !== digest) return { success: false, error: { code: "integrity-mismatch" } };
        return { success: true, data: factory(build, trace, pause, snapshots) };
      },
    },
  };
}

export class Workspace extends GuardedWorkspace {
  async open() {
    await this.change(fixture("A", this.trace), "A");
  }

  async replace() {
    await this.change(fixture("B", this.trace), "B");
  }

  holdNextResult() {
    const arrived = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    this.beforeCommit = () => {
      arrived.resolve();
      return release.promise;
    };
    return { arrived, release };
  }
}
