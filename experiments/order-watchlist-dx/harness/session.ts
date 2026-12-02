import type { ArtifactBinding, Clock, InvocationContext, JsonValue } from "@pylons/contracts";
import { createRuntime, type VersionOwnership } from "@pylons/core";
import { type CallCommand, type DeliverEvent, receiptSchema } from "../watchlist.generated.ts";
import type { WatchlistOwner } from "./owner.ts";
import { capability, planFor } from "./plan.ts";
import { watchlistService } from "./service.ts";

function trackedClock() {
  const pending = new Set<ReturnType<typeof setTimeout>>();
  const clock: Clock = {
    now: Date.now,
    schedule(delay, callback) {
      const timer = setTimeout(() => {
        pending.delete(timer);
        callback();
      }, delay);
      pending.add(timer);
      return {
        dispose() {
          pending.delete(timer);
          clearTimeout(timer);
        },
      };
    },
  };
  return { clock, pending };
}

function trustedRequests(authorizationId: string) {
  const tokens = { cli: Object.freeze({}), feed: Object.freeze({}), outsider: Object.freeze({}) };
  let transaction = 0;
  return {
    context(role: keyof typeof tokens): InvocationContext {
      return {
        principal: { subjectId: role },
        credential: { reference: authorizationId },
        transaction: { id: `watchlist-${++transaction}` },
        cancellation: { cancelled: false, onCancel: () => ({ dispose() {} }) },
        hostContext: tokens[role],
      };
    },
    isFeed: (request: InvocationContext) => request.hostContext === tokens.feed,
    isCli: (request: InvocationContext) => request.hostContext === tokens.cli,
  };
}

export async function createSession(owner: WatchlistOwner, versionOwnership: VersionOwnership, tenantId: string) {
  const sessionId = "local-walkthrough";
  const context = { scope: { hostId: "local-cli", tenantId }, authorizationId: "trusted-local-watchlist" };
  const { plan, binding } = await planFor(context);
  const { clock, pending } = trackedClock();
  const { context: request, isFeed, isCli } = trustedRequests(context.authorizationId);
  const diagnostics: string[] = [];
  let cleaned = 0;
  const factory = watchlistService(owner, sessionId, isFeed, () => cleaned++);
  const local = (candidate?: ArtifactBinding) =>
    candidate?.locator === binding.locator && candidate.loaderId === binding.loaderId && candidate.integrity.digest === binding.integrity.digest;
  const runtime = createRuntime({
    context,
    host: "cli",
    hostContractVersion: "1",
    versionOwnership,
    bounds: { source: 2000, policy: 2000, load: 2000, activation: 2000, invocation: 2000, replacement: 2000, cleanup: 2000 },
    source: { read: async () => ({ success: true, data: plan }) },
    loader: { load: async (load) => (local(load.binding) ? { success: true, data: factory } : { success: false, error: { code: "denied" } }) },
    policy: { evaluate: async ({ binding }) => (local(binding) ? { kind: "allow" } : { kind: "deny", code: "untrusted" }) },
    authority: { authorize: async ({ invocation }) => ({ kind: isCli(invocation) || isFeed(invocation) ? "allow" : "deny" }) },
    clock,
    observer: { observe() {} },
    diagnostics: { write: ({ code }) => diagnostics.push(code) },
    supportedContributionKinds: [],
    securityStartupCapabilities: [],
    hostCapabilities: [],
  });
  return { runtime, request, diagnostics, cleanup: () => ({ providers: cleaned, timers: pending.size }) };
}

export function watchlistClient({ runtime, request }: Awaited<ReturnType<typeof createSession>>) {
  const raw = (input: JsonValue, role: "cli" | "feed" | "outsider" = "cli") => runtime.invoke(capability, input, request(role));
  async function send(input: JsonValue, role: "cli" | "feed") {
    const result = await raw(input, role);
    if (!result.success) throw new Error(`Watchlist call failed: ${result.error.code}`);
    return receiptSchema.parse(result.data);
  }
  const call: CallCommand = (name, input) => send({ kind: "command", name, input }, "cli");
  const deliver: DeliverEvent = (name, input) => send({ kind: "event", name, input }, "feed");
  return { call, deliver, raw };
}
