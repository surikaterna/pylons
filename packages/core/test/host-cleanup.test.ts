import { expect, test } from "bun:test";
import type { HostRuntime } from "../src/host.js";
import { hostCleanup } from "../src/host-cleanup.js";
import type { Runtime } from "../src/types.js";
import { deferred, flush, TestClock } from "./fixtures.js";

type Outcome = Awaited<ReturnType<Runtime["shutdown"]>>;
const success: Outcome = { success: true, data: undefined };
const failed: Outcome = { success: false, error: { code: "cleanup-failed" } };
const timeout: Awaited<ReturnType<HostRuntime["dispose"]>> = { success: false, error: { code: "cleanup-timeout" } };

test.each(["throw", "reject", "failure"])("both fences run synchronously and join after %s", async (mode) => {
  const clock = new TestClock();
  const calls: string[] = [];
  const other = deferred<Outcome>();
  const runtime = {
    revoke() {
      calls.push("revoke");
      if (mode === "throw") throw new Error("private");
      if (mode === "reject") return Promise.reject(new Error("private"));
      return Promise.resolve(failed);
    },
    shutdown() {
      calls.push("shutdown");
      return other.promise;
    },
  };
  const cleanup = hostCleanup(runtime, clock, 10, () => calls.push("detach"));
  const pending = cleanup.dispose();
  expect(calls).toEqual(["detach", "revoke", "shutdown"]);
  expect(cleanup.dispose()).toBe(pending);
  await flush();
  expect(clock.pending).toBe(1);
  other.resolve(success);
  expect(await pending).toStrictEqual(failed);
  expect(clock.pending).toBe(0);
  expect(cleanup.dispose()).toBe(pending);
});

test("throwing detach cannot strand the shared join or skip either fence", async () => {
  const calls: string[] = [];
  const clock = new TestClock();
  const fence = async (name: string) => {
    calls.push(name);
    return success;
  };
  const runtime = { revoke: () => fence("revoke"), shutdown: () => fence("shutdown") };
  let nested: Promise<unknown> | undefined;
  const cleanup = hostCleanup(runtime, clock, 10, () => {
    nested = cleanup.dispose();
    calls.push("detach");
    throw new Error("private");
  });
  const pending = cleanup.dispose();
  expect(nested).toBe(pending);
  expect(calls).toEqual(["detach", "revoke", "shutdown"]);
  expect(await pending).toStrictEqual(success);
  expect(clock.pending).toBe(0);
});

test("one deadline bounds both fences, even with late rejections", async () => {
  const clock = new TestClock();
  const late = deferred<void>();
  let observed = 0;
  const reject = async () => {
    await late.promise;
    observed++;
    throw new Error("private");
  };
  const cleanup = hostCleanup({ revoke: reject, shutdown: reject }, clock, 10, () => {});
  const pending = cleanup.dispose();
  expect(clock.pending).toBe(1);
  clock.advance(10);
  expect(await pending).toStrictEqual(timeout);
  late.resolve();
  await flush();
  expect(observed).toBe(2);
  expect(clock.pending).toBe(0);
});

test.each(["throw", "inline", "normal"])("terminal join installed before %s scheduler and cleanup callbacks", async (mode) => {
  const nested: Promise<unknown>[] = [];
  const closed: boolean[] = [];
  function reenter() {
    closed.push(cleanup.closed());
    nested.push(cleanup.dispose());
  }
  const clock = new TestClock();
  let released = 0;
  clock.schedule = (_, callback) => {
    reenter();
    if (mode === "throw") throw new Error("private");
    if (mode === "inline") callback();
    return {
      dispose() {
        released++;
        callback();
      },
    };
  };
  const fence = async () => {
    reenter();
    return success;
  };
  const cleanup = hostCleanup({ revoke: fence, shutdown: fence }, clock, 10, reenter);
  const pending = cleanup.dispose();
  expect(closed).toEqual([true, true, true, true]);
  for (const join of nested) expect(join).toBe(pending);
  expect(await pending).toStrictEqual(mode === "throw" ? failed : mode === "inline" ? timeout : success);
  expect(released).toBe(Number(mode !== "throw"));
});
