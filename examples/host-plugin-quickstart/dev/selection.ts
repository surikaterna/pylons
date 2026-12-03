import type { InvocationContext } from "@pylons/contracts";
import type { Runtime } from "@pylons/core";
import { localContext, type localSession } from "../fixture-context.js";
import type { Approval } from "../operator-catalog.js";
import { isTitleInput, sameCapability } from "../title-contract.js";
import { devBinding, type Invocation } from "./bridge.js";
import { PeerFeed } from "./feed.js";
import { type Build, StalePeerRead, type trustedPeer } from "./peer.js";
import { prepareRealm } from "./realm.js";
import { approvedSlots, type Slot } from "./slots.js";
import { DevStop } from "./stop.js";

type Note = (text: string) => void;
type Realm = Awaited<ReturnType<typeof prepareRealm>>;
type Peer = ReturnType<typeof trustedPeer>;
type Session = ReturnType<typeof localSession>;
type SlotData = { packages: readonly unknown[]; approvals: readonly Approval[]; origin: string; cursor: number; operatorCatalog: unknown };
type Failure = { readonly success: false; readonly error: { readonly code: "unavailable" } };
type Boot = { build: Build; realm: Realm; controller: AbortController };
type Demand = Awaited<ReturnType<Runtime["demand"]>>;
const unavailable: Failure = { success: false, error: { code: "unavailable" } };

class SlotSelection {
  private latest: Build;
  private permission: AbortController | undefined;
  private active: Boot | undefined;
  private candidate: AbortController | undefined;
  private flight = Promise.resolve();
  private attempted: number | undefined;
  private suspended = false;
  private observation = new AbortController();
  private queued = false;
  private draining = false;

  constructor(
    private readonly peer: Peer,
    private readonly data: SlotData,
    private readonly slot: Slot,
    private readonly authorized: () => boolean,
    private readonly note: Note,
    private readonly resync: (cause: StalePeerRead["code"]) => void,
  ) {
    this.latest = slot.initial;
  }

  private report(build: Build, code: string) {
    this.note(`Dev · ${code} · ${this.slot.definition.pluginId} · ${build.id}`);
  }

  private async prepare(build: Build, permission: AbortSignal, signal: AbortSignal) {
    try {
      this.report(build, "fetch");
      const { approvals: localApprovals, origin, packages } = this.data;
      const bytes = await this.peer.bytes(build, signal);
      if (signal.aborted || !this.authorized()) return false;
      const binding = devBinding(this.slot.binding, origin, build);
      const approvals = [...localApprovals.filter(({ bindings }) => !bindings.length), { definition: this.slot.definition, bindings: [binding] }];
      const realm = await prepareRealm({ packages, approvals, binding, bytes }, signal);
      const candidate = { build, realm, controller: new AbortController() };
      if (signal.aborted || !this.authorized() || this.latest !== build) {
        await this.retire(candidate);
        return false;
      }
      const previous = this.active;
      this.active = candidate;
      this.report(build, "selected");
      if (previous) await this.retire(previous);
      return true;
    } catch (error) {
      if (permission.aborted) return false;
      if (signal.aborted) {
        this.report(build, "cancelled");
        return false;
      }
      this.report(build, error instanceof Error ? error.message : "activation-failed");
      return error instanceof StalePeerRead ? error : true;
    }
  }

  private async retire(previous: Boot) {
    previous.controller.abort(new DevStop("replaced"));
    const closed = await previous.realm.retire();
    this.report(previous.build, closed ? "retired" : "detached");
  }

  private async attempt() {
    const { latest: build, permission } = this;
    if (this.suspended || !permission || permission.signal.aborted || !this.authorized()) return;
    if (build.publishedAt === this.attempted || build.id === this.active?.build.id) return;
    const next = new AbortController();
    this.candidate = next;
    try {
      const observed = await this.prepare(build, permission.signal, AbortSignal.any([next.signal, permission.signal]));
      if (!observed || this.permission !== permission) return;
      // One attempt (and at most one 404 recovery) per observed slot publication.
      this.attempted = build.publishedAt;
      if (observed instanceof StalePeerRead) this.resync(observed.code);
    } finally {
      this.candidate = undefined;
    }
  }

  private schedule() {
    if (!this.permission || this.suspended) return this.flight;
    this.queued = true;
    if (this.draining) return this.flight;
    this.draining = true;
    this.flight = this.flight.then(async () => {
      try {
        while (this.queued) {
          this.queued = false;
          await this.attempt();
        }
      } finally {
        this.draining = false;
      }
    });
    return this.flight;
  }

  async demand(): Promise<Demand> {
    if (this.suspended || !this.authorized()) return unavailable;
    this.permission ??= new AbortController();
    const { permission, observation } = this;
    if (!this.active) await this.schedule();
    permission.signal.throwIfAborted();
    return this.active && !observation.signal.aborted && this.authorized() ? { success: true, data: undefined } : unavailable;
  }

  async invoke(title: string, context: InvocationContext): Promise<Invocation> {
    const { active, permission, observation } = this;
    if (this.suspended || !active || !permission || !this.authorized() || context.cancellation.cancelled) return unavailable;
    const signal = AbortSignal.any([permission.signal, active.controller.signal, observation.signal]);
    const reply = await active.realm.invoke(title, signal);
    permission.signal.throwIfAborted();
    active.controller.signal.throwIfAborted();
    observation.signal.throwIfAborted();
    if (!this.authorized() || context.cancellation.cancelled || active !== this.active) return unavailable;
    return reply?.kind === "invoked" ? reply.outcome : unavailable;
  }

  publication(build: Build) {
    if (build.publishedAt !== this.latest.publishedAt) {
      this.latest = build;
      this.candidate?.abort();
    } else if (!this.suspended) return;
    if (this.suspended) {
      this.suspended = false;
      this.observation = new AbortController();
    }
    void this.schedule();
  }

  fence() {
    this.suspended = true;
    this.observation.abort(new DevStop("resync"));
    this.candidate?.abort();
  }

  revoke(reason: DevStop) {
    this.permission?.abort(reason);
    this.permission = undefined;
    this.attempted = undefined;
    const previous = this.active;
    this.active = undefined;
    if (previous) this.flight = Promise.all([this.flight, this.retire(previous)]).then(() => undefined);
    return this.flight;
  }
}

type Lookup = (provider: Parameters<Runtime["demand"]>[0]) => SlotSelection | undefined;

function runtimeFor(find: Lookup, session: Session, signal: AbortSignal): Pick<Runtime, "demand" | "invoke"> {
  return {
    async demand(provider, cancellation) {
      signal.throwIfAborted();
      if (cancellation.cancelled) return unavailable;
      return find(provider)?.demand() ?? unavailable;
    },
    async invoke(provider, title, context) {
      signal.throwIfAborted();
      if (!isTitleInput(title) || !session.canRun(localContext, context)) return unavailable;
      return find(provider)?.invoke(title, context) ?? unavailable;
    },
  };
}

function slotBuilds(slots: readonly Slot[]) {
  return new Map(slots.map(({ definition, initial }) => [definition.pluginId, initial]));
}

export function selections(peer: Peer, data: SlotData, slots: readonly Slot[], session: Session, note: Note) {
  const lifetime = new AbortController();
  const authorized = () => !lifetime.signal.aborted && session.canRun(localContext, session.invocation());
  const entries = slots.map((slot) => ({ slot, selection: new SlotSelection(peer, data, slot, authorized, note, (cause) => feed.resync(cause)) }));
  const find: Lookup = (provider) => entries.find(({ slot }) => sameCapability(slot.provider, provider))?.selection;
  const revoke = (reason: DevStop) => Promise.all(entries.map(({ selection }) => selection.revoke(reason)));
  const close = async (reason = new DevStop("disconnected")) => {
    lifetime.abort(reason);
    await revoke(reason);
  };
  const feed = new PeerFeed(peer, { cursor: data.cursor, builds: slotBuilds(slots) }, lifetime.signal, {
    fence() {
      for (const { selection } of entries) selection.fence();
    },
    async validate(catalog) {
      return slotBuilds((await approvedSlots(data.operatorCatalog, catalog)).slots);
    },
    publish(builds) {
      for (const { slot, selection } of entries) {
        const build = builds.get(slot.definition.pluginId);
        if (build) selection.publication(build);
      }
    },
    async stop(reason) {
      note(reason.message);
      await close(reason);
    },
  });
  return {
    runtime: runtimeFor(find, session, lifetime.signal),
    roleChanged() {
      if (!authorized()) void revoke(new DevStop("revoked"));
    },
    cancel(provider: Parameters<Runtime["demand"]>[0]) {
      void find(provider)?.revoke(new DevStop("cancelled"));
    },
    close,
    follow: () => feed.poll(),
  };
}
