import type { ArtifactBinding } from "@pylons/contracts";
import type { Runtime } from "@pylons/core";
import type { Approval } from "../operator-catalog.js";
import type { Build } from "./peer.js";

export type Prepare = Readonly<{
  packages: readonly unknown[];
  approvals: readonly Approval[];
  binding: ArtifactBinding;
  bytes: ArrayBuffer;
}>;

export type Command = { kind: "prepare"; id: number; data: Prepare } | { kind: "invoke"; id: number; title: string } | { kind: "close"; id: number };

export type Invocation = Awaited<ReturnType<Runtime["invoke"]>>;

export type Reply =
  | { kind: "failed"; id: number; code: "load-failed" | "activation-failed" | "cleanup-failed" }
  | { kind: "ready" | "closed"; id: number }
  | { kind: "invoked"; id: number; outcome: Invocation };

export function matchesBinding(actual: ArtifactBinding, expected: ArtifactBinding) {
  return (
    actual.locator === expected.locator &&
    actual.artifactVersion === expected.artifactVersion &&
    actual.extensionId === expected.extensionId &&
    actual.artifactKey === expected.artifactKey &&
    actual.loaderId === expected.loaderId &&
    actual.integrity.algorithm === expected.integrity.algorithm &&
    actual.integrity.digest === expected.integrity.digest
  );
}

export function devBinding(binding: ArtifactBinding, origin: string, build: Build): ArtifactBinding {
  return {
    extensionId: binding.extensionId,
    artifactKey: binding.artifactKey,
    loaderId: "example-local-devhost",
    artifactVersion: build.id,
    locator: new URL(build.url, origin).href,
    integrity: { algorithm: "sha256", digest: build.id },
  };
}
