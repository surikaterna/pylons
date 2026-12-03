export const grantDuration = 60 * 60_000;
export const inspectionBudget = 120_000;
export const bridgeBudget = inspectionBudget + 5000;

const guidance = {
  expired: "Dev grant expired. Choose Start new dev session, then run the action and re-arm the breakpoint in its new frame.",
  timeout: "Debug inspection timed out. Resume if still paused, run the action again and re-arm the breakpoint in its new frame.",
  revoked: "Action interrupted by the local role change. Return to Editor and run it again; this does not renew the dev grant.",
  replaced: "The action frame changed. Re-arm the breakpoint in the selected frame before running again.",
  disconnected: "Dev producer disconnected. Restart the launcher and open its new editor URL.",
};

export class DevStop extends Error {
  constructor(readonly code: keyof typeof guidance) {
    super(guidance[code]);
  }
}

function issueGrant(onExpire: (reason: DevStop) => void) {
  const controller = new AbortController();
  const expiresAt = Date.now() + grantDuration;
  const expire = () => {
    if (controller.signal.aborted) return;
    clearTimeout(timer);
    const reason = new DevStop("expired");
    controller.abort(reason);
    onExpire(reason);
  };
  const timer = setTimeout(expire, grantDuration);
  return {
    expiresAt,
    signal: controller.signal,
    expire,
    check() {
      if (Date.now() >= expiresAt) expire();
      controller.signal.throwIfAborted();
    },
    close() {
      clearTimeout(timer);
    },
  };
}

export type DevGrant = ReturnType<typeof issueGrant>;

export function debugSession(onExpire: (reason: DevStop) => void, signal: AbortSignal) {
  let grant = issueGrant(onExpire);
  signal.addEventListener("abort", () => grant.close(), { once: true });
  return {
    current: () => grant,
    renew() {
      if (grant.signal.aborted && !signal.aborted) {
        grant.close();
        grant = issueGrant(onExpire);
      }
      return grant;
    },
  };
}
