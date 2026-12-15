import { fromAbortSignal } from "@pylons/contracts/abort";
import { createClock, invokeHostMethod } from "@pylons/core/host";

type Gallery = { loadAllThemes(): Promise<void>; canRead(): boolean; isCurrent(): boolean; showLoaded(): void };

export async function refreshGallery(view: Gallery, signal: AbortSignal): Promise<void> {
  const { result, cleanup } = await invokeHostMethod({
    capability: { capabilityId: "gallery.loadAllThemes", contractVersion: "1.0.0" },
    authorizationId: "gallery.local",
    host: "browser",
    authorized: () => view.canRead(),
    isReady: () => view.isCurrent(),
    lifetime: fromAbortSignal(signal),
    clock: createClock(globalThis),
    invocationMs: 4000,
    cleanupMs: 500,
    method: () => view.loadAllThemes(),
  });
  if (!cleanup.success) console.warn("[gallery]", cleanup.error.code);
  if (!result.success) throw new Error(result.error.code);
  if (!cleanup.success || signal.aborted || !view.canRead() || !view.isCurrent()) return;
  view.showLoaded();
}
