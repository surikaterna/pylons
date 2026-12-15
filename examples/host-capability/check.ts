import { cancellationFrom, closeTitle, refreshTitle } from "./title.js";

function check(ok: boolean, message: string) {
  if (!ok) throw new Error(message);
}

async function failure(call: Promise<void>) {
  try {
    await call;
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
  throw new Error("Expected rejection");
}

function checkBridge() {
  const owner = new AbortController();
  const cancellation = cancellationFrom(owner.signal);
  let notifications = 0;
  const count = () => notifications++;
  const handle = cancellation.onCancel(count);
  handle.dispose();
  handle.dispose();
  cancellation.onCancel(count);
  owner.abort();
  check(cancellation.cancelled && notifications === 1, "disposed listener fired or live listener missed cancellation");
  cancellation.onCancel(count);
  check(notifications === 2, "late subscriber missed abort");
}

async function checkTeardown() {
  const calls: string[] = [];
  const done = Promise.withResolvers<void>();
  const closing = closeTitle({
    async revoke() {
      calls.push("revoke");
      await done.promise;
      return { success: true, data: undefined };
    },
    async shutdown() {
      calls.push("shutdown");
      return { success: false, error: { code: "cleanup-failed" } };
    },
  });
  check(calls.join() === "revoke,shutdown", "both fences must start immediately");
  done.resolve();
  check((await failure(closing)) === "cleanup-failed", "cleanup failure hidden");
}

let calls = 0;
const titles: string[] = [];
const request = {
  service: {
    async loadTitle() {
      calls++;
      return "Draft";
    },
  },
  authorized: () => true,
  current: () => true,
  signal: new AbortController().signal,
  publish: (title: string) => titles.push(title),
};

async function checkPending(change: "abort" | "replace" | "revoke") {
  const owner = new AbortController();
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<string>();
  let current = true;
  let authorized = true;
  const rejected = failure(
    refreshTitle({
      ...request,
      signal: owner.signal,
      current: () => current,
      authorized: () => authorized,
      service: {
        loadTitle() {
          calls++;
          started.resolve();
          return pending.promise;
        },
      },
    }),
  );
  await started.promise;
  if (change === "abort") {
    owner.abort();
    // Revocation invalidates readiness before Core reports caller cancellation.
    check((await rejected) === "unavailable", "abort did not fence the pending invocation");
  }
  if (change === "replace") current = false;
  if (change === "revoke") authorized = false;
  pending.resolve("Stale");
  check((await rejected) === "unavailable", "stale service or grant accepted");
}

checkBridge();
await checkTeardown();
await failure(refreshTitle({ ...request, signal: AbortSignal.abort() }));
await failure(refreshTitle({ ...request, authorized: () => false }));
check(calls === 0, "started without permission");
await refreshTitle(request);
await checkPending("abort");
await checkPending("replace");
await checkPending("revoke");
for (const mode of ["throw", "timeout"]) {
  const service = {
    async loadTitle(): Promise<string> {
      calls++;
      if (mode === "throw") throw new Error("offline");
      return new Promise(() => {});
    },
  };
  check((await failure(refreshTitle({ ...request, service }))) === "provider-failed", `unexpected ${mode} diagnostic`);
}
check(calls === 6 && titles.join() === "Draft", "retry, missing call or stale publication");
console.log("PASS: one title published; cancellation, readiness, authorization and teardown checked");
