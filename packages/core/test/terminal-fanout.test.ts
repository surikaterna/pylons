import { expect, test } from "bun:test";
import type { LifecycleEvent, Result, RuntimeSnapshot } from "@pylons/contracts";
import { capability, extension, type Hooks, harness, plan, request, signal } from "./fixtures.js";

const ok: Result<undefined, never> = { success: true, data: undefined };
const provided = { capabilityId: "secondary", contractVersion: "opaque" };
const capabilities = [capability, provided];
const selection = (value: number) => ({ id: "base", entries: [extension("entry", [], capabilities)], value });
const candidate = (revision: string, value: number) => plan([selection(value)], revision);
const trace = ({ state, generation }: RuntimeSnapshot) => `${generation.generationId}:${state}`;

function controls() {
  let allowed = true;
  const calls = { cleanup: 0, replace: 0, invoke: 0 };
  let step = (_origin: string, _snapshot?: RuntimeSnapshot) => {};
  return {
    calls,
    notify: (origin: string, snapshot?: RuntimeSnapshot) => step(origin, snapshot),
    reenter(callback: typeof step) {
      step = callback;
    },
    permit(value: boolean) {
      allowed = value;
    },
    hooks: {
      async policy() {
        return allowed ? { kind: "allow" } : { kind: "deny", code: "unauthorized" };
      },
      async activate({ providers }) {
        for (const entry of capabilities)
          providers.register(entry, {
            async invoke() {
              calls.invoke++;
              return { success: true, data: null };
            },
          });
        return {
          success: true,
          data: {
            async cleanup() {
              calls.cleanup++;
              step("cleanup");
              return ok;
            },
            async replaceConfiguration(configuration) {
              calls.replace++;
              step("replace");
              return { kind: "applied", appliedRevision: configuration.revision };
            },
          },
        };
      },
    } satisfies Hooks,
  };
}

function fixture() {
  const c = controls();
  const events: LifecycleEvent[] = [];
  const first: RuntimeSnapshot[] = [];
  const second: RuntimeSnapshot[] = [];
  const h = harness(candidate("r1", 1), c.hooks, {
    observer: {
      observe(event) {
        events.push(event);
        if (event.kind === "state-changed") c.notify("observer", event.snapshot);
        else if (!event.ready) c.notify("withdrawal");
      },
    },
  });
  h.runtime.onState((state) => {
    first.push(state);
    c.notify("first", state);
  });
  const subscription = h.runtime.onState((state) => {
    second.push(state);
    c.notify("second", state);
  });
  return {
    ...h,
    ...c,
    events,
    first,
    second,
    subscription,
    stage(revision: string, permit: boolean) {
      c.permit(permit);
      h.setPlan(candidate(revision, 2));
    },
  };
}

type Fixture = ReturnType<typeof fixture>;
type Runtime = Fixture["runtime"];

async function begin(f: Fixture): Promise<string> {
  expect(await f.runtime.refresh()).toEqual(ok);
  expect(await f.runtime.demand(capability, signal())).toEqual(ok);
  const id = f.runtime.snapshots()[0]?.generation.generationId;
  if (!id) throw new Error("Missing generation");
  return id;
}

function states(f: Fixture): RuntimeSnapshot[] {
  return f.events.flatMap((event) => (event.kind === "state-changed" ? [event.snapshot] : []));
}

function oldTrace(f: Fixture, id: string): string[] {
  return f.events.flatMap((event) => {
    if (event.kind === "state-changed") return event.snapshot.generation.generationId === id ? [event.snapshot.state] : [];
    if (event.generation.generationId !== id) return [];
    return [`${event.capability.capabilityId}:${event.ready}`];
  });
}

async function expectFenced(runtime: Runtime): Promise<void> {
  expect(runtime.metadata()).toEqual([]);
  expect((await runtime.demand(capability, signal())).success).toBe(false);
  expect((await runtime.invoke(capability, null, request())).success).toBe(false);
}

async function recover(f: Fixture, prior: string): Promise<void> {
  f.stage("r3", true);
  expect(await f.runtime.refresh()).toEqual(ok);
  expect((await f.runtime.invoke(capability, null, request())).success).toBe(false);
  expect(await f.runtime.demand(capability, signal())).toEqual(ok);
  expect(f.runtime.snapshots()[0]?.generation.generationId).not.toBe(prior);
  expect((await f.runtime.invoke(capability, null, request())).success).toBe(true);
  expect(f.calls.invoke).toBe(1);
}

const terminalCases: [string, "control" | "revoke" | "shutdown"][] = [
  ["none", "control"],
  ["cleanup", "revoke"],
  ["withdrawal", "revoke"],
  ["observer", "revoke"],
  ["first", "revoke"],
  ["second", "revoke"],
  ["withdrawal", "shutdown"],
  ["first", "shutdown"],
];

test.each(terminalCases)("terminal callback %s / %s keeps ordered g1 fanout", async (origin, action) => {
  const f = fixture();
  const { runtime } = f;
  const old = await begin(f);
  const start = f.first.length;
  const fences: ReturnType<Runtime["revoke"]>[] = [];
  let installed: string | undefined;
  f.reenter((at, state) => {
    if (at !== origin || action === "control" || fences.length || (state && trace(state) !== `${old}:denied`)) return;
    installed = runtime.snapshots()[0]?.generation.generationId;
    const fence = () => (action === "shutdown" ? runtime.shutdown() : runtime.revoke());
    fences.push(fence(), fence());
  });
  f.stage("r2", false);
  expect((await runtime.refresh()).success).toBe(action === "control");
  expect(fences).toHaveLength(action === "control" ? 0 : 2);
  if (fences.length) {
    expect(fences[0]).toBe(fences[1]);
    expect(await fences[0]).toEqual(ok);
  }
  await expectFenced(runtime);
  expect(f.calls).toEqual({ cleanup: 1, replace: 0, invoke: 0 });
  expect(f.counts()).toMatchObject({ loads: 1, activations: 1, authorizations: 0 });
  const final = runtime.snapshots()[0];
  if (!final) throw new Error("Missing terminal snapshot");
  expect(final.state).toBe(action === "shutdown" ? "stopped" : "denied");
  expect(final.generation.generationId === old).toBe(origin === "cleanup");
  if (fences.length) expect(installed).toBe(final.generation.generationId);
  expect(f.first.slice(start).map(trace)).toEqual(origin === "cleanup" ? [`${old}:denied`] : [`${old}:denied`, trace(final)]);
  expect(f.first).toEqual(states(f));
  expect(f.second).toEqual(f.first);
  const retired = [
    "blocked",
    "loading",
    "activating",
    "ready",
    ...[true, false].flatMap((ready) => capabilities.map((c) => `${c.capabilityId}:${ready}`)),
    "denied",
  ];
  expect(oldTrace(f, old)).toEqual(retired);
  f.reenter(() => {});
  if (action !== "shutdown") await recover(f, old);
  await runtime.shutdown();
  expect(f.calls.cleanup).toBe(action === "shutdown" ? 1 : 2);
  expect(oldTrace(f, old)).toEqual(retired);
});

test.each(["none", "observer", "first", "second"])("replacement READY callback %s never delivers positive state after the fence", async (origin) => {
  const f = fixture();
  const { runtime } = f;
  const id = await begin(f);
  const start = f.first.length;
  const wasFenced = origin !== "none";
  const fences: ReturnType<Runtime["revoke"]>[] = [];
  f.reenter((at, state) => {
    if (at !== origin || state?.state !== "ready") return;
    fences.push(runtime.revoke(), runtime.revoke());
  });
  f.stage("r2", true);
  expect((await runtime.refresh()).success).toBe(!wasFenced);
  const ready = `${id}:ready`;
  const final = `${id}:${wasFenced ? "denied" : "ready"}`;
  expect(states(f).slice(start).map(trace)).toEqual(wasFenced ? [ready, final] : [ready]);
  expect(f.first.slice(start).map(trace)).toEqual(origin === "observer" || !wasFenced ? [final] : [ready, final]);
  expect(f.second.slice(start).map(trace)).toEqual(origin === "second" ? [ready, final] : [final]);
  expect(f.events.flatMap((event) => (event.kind === "provider-changed" ? [event.ready] : []))).toEqual(wasFenced ? [true, true, false, false] : [true, true]);
  expect(f.calls).toEqual({ cleanup: wasFenced ? 1 : 0, replace: 1, invoke: 0 });
  f.reenter(() => {});
  if (wasFenced) {
    expect(fences).toHaveLength(2);
    expect(fences[0]).toBe(fences[1]);
    expect(await fences[0]).toEqual(ok);
    await expectFenced(runtime);
    await recover(f, id);
  }
  await runtime.shutdown();
  expect(f.calls.cleanup).toBe(wasFenced ? 2 : 1);
});

test("terminal dispatch keeps the existing listener snapshot; later events use updated subscriptions", async () => {
  const f = fixture();
  const id = await begin(f);
  const late: RuntimeSnapshot[] = [];
  f.reenter((origin, snapshot) => {
    if (origin !== "first" || !snapshot || trace(snapshot) !== `${id}:denied`) return;
    f.subscription.dispose();
    f.runtime.onState((state) => late.push(state));
    void f.runtime.revoke();
  });
  f.stage("r2", false);
  expect((await f.runtime.refresh()).success).toBe(false);
  expect(f.second.at(-1)).toEqual(f.first.find((state) => trace(state) === `${id}:denied`));
  expect(late).toEqual(f.first.slice(-1));
  expect(late[0]?.generation.generationId).not.toBe(id);
  await f.runtime.shutdown();
});

test("a displaced generation's terminal commits even when a later replacement callback fences the batch", async () => {
  const other = (value: number) => ({ id: "other", entries: [extension("entry", [], [provided])], value });
  let fence: ReturnType<Runtime["revoke"]> | undefined;
  let installed: string | undefined;
  const { runtime, events, counts, setPlan } = harness(plan([{ id: "base", entries: [extension()] }, other(1)], "r1"), {
    async replace(revision) {
      installed = runtime.snapshots().find((state) => state.generation.definition.pluginId === "base")?.generation.generationId;
      fence = runtime.revoke();
      return { kind: "applied", appliedRevision: revision };
    },
  });
  const feeds: RuntimeSnapshot[][] = [[], []];
  for (const feed of feeds) runtime.onState((state) => feed.push(state));
  expect(await runtime.refresh()).toEqual(ok);
  for (const cap of capabilities) expect(await runtime.demand(cap, signal())).toEqual(ok);
  const id = runtime.snapshots()[0]?.generation.generationId;
  const start = events.length;
  setPlan(plan([{ id: "base", entries: [extension()], enabled: false }, other(2)], "r2"));
  expect((await runtime.refresh()).success).toBe(false);
  expect(await fence).toEqual(ok);
  // The replacement callback gets the old coherent public view, but the fence sees the new lookup.
  expect(installed).toBe(id);
  const final = runtime.snapshots();
  expect(final[0]?.generation.generationId).not.toBe(id);
  const terminal = events.slice(start).flatMap((event) => (event.kind === "state-changed" ? [event.snapshot] : []));
  expect(terminal.map(trace)).toEqual([`${id}:disabled`, ...final.map(trace)]);
  for (const feed of feeds) expect(feed.slice(-terminal.length)).toEqual(terminal);
  await expectFenced(runtime);
  expect(counts()).toMatchObject({ loads: 2, activations: 2, cleanups: 2, authorizations: 0 });
  await runtime.shutdown();
  expect(counts().cleanups).toBe(2);
});
