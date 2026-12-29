import assert from "node:assert/strict";
import { activateCaller } from "./caller.ts";
import { OutboundHost } from "./outbound.ts";

type Scenario = "success" | "failure" | "revoked" | "disposed" | "timeout" | "closed";

async function trial(scenario: Scenario) {
  const host = new OutboundHost();
  const { notices } = host;
  const caller = await activateCaller("viewer", host);
  const send = () => caller.actions.customerViewed("one");
  const release = Promise.withResolvers<void>();
  let cancelled = false;
  notices.handle = async (signal) => {
    const subscription = signal.onCancel(() => {
      cancelled = true;
    });
    try {
      await release.promise;
    } finally {
      subscription.dispose();
    }
  };
  try {
    await assert.rejects(caller.actions.customerViewed("other"), /invalid notice/);
    notices.allowed = false;
    await assert.rejects(send(), /guard: unavailable/);
    assert.deepEqual(notices.events, ["guard: unavailable"]);
    notices.allowed = true;
    assert.equal(await send(), undefined);
    assert.deepEqual(notices.events, ["guard: unavailable", "entered"]);
    await assert.rejects(send(), /busy/);
    if (scenario === "success") release.resolve();
    if (scenario === "failure") release.reject(Error("late failure"));
    if (scenario === "revoked") caller.revoke();
    if (scenario === "disposed") await caller.dispose();
    if (scenario === "closed") await host.close();
    await notices.drain();
    if (scenario === "revoked" || scenario === "disposed") await assert.rejects(send(), new RegExp(scenario));
    if (scenario === "closed") await assert.rejects(send(), /stopped/);
    if (scenario !== "success" && scenario !== "failure") assert.ok(cancelled);
  } finally {
    release.resolve();
    await caller.dispose();
    await host.close();
  }
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(host.snapshot(), { id: "one", name: "Original", revision: 0 });
  checkEvents(scenario, notices.events);
}

function checkEvents(scenario: Scenario, events: string[]) {
  assert.equal(events.length, 3);
  const last = events[2] ?? "";
  if (scenario === "success") assert.equal(last, "completed");
  else if (scenario === "failure" || scenario === "timeout") assert.equal(last, "guard: provider-failed");
  else assert.match(last, /^guard: (cancelled|unavailable)$/);
  console.log("signal", scenario, events);
}

const unhandled: unknown[] = [];
const observe = (reason: unknown) => unhandled.push(reason);
process.on("unhandledRejection", observe);
try {
  for (const scenario of ["success", "failure", "revoked", "disposed", "timeout", "closed"] as const) await trial(scenario);
  assert.deepEqual(unhandled, []);
} finally {
  process.off("unhandledRejection", observe);
}
