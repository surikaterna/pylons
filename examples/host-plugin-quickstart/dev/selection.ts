import type { InvocationContext } from "@pylons/contracts";
import type { Runtime } from "@pylons/core";
import { localContext, type localSession } from "../fixture-context.js";
import type { Approval } from "../operator-catalog.js";
import { isTitleInput, sameCapability } from "../title-contract.js";
import { devBinding, type Invocation } from "./bridge.js";
import { bridgeBudget, type DevGrant, DevStop } from "./debug-session.js";
import type { Build, trustedPeer } from "./peer.js";
import { prepareRealm } from "./realm.js";
import type { Slot } from "./slots.js";

type Note = (text: string) => void;
type Realm = Awaited<ReturnType<typeof prepareRealm>>;
type Peer = ReturnType<typeof trustedPeer>;
type Session = ReturnType<typeof localSession>;
type SlotData = { packages: readonly unknown[]; approvals: readonly Approval[]; origin: string };
type Failure = { readonly success: false; readonly error: { readonly code: "unavailable" } };
type Permit = { grant: DevGrant; controller: AbortController; signal: AbortSignal };
type Boot = { build: Build; realm: Realm; controller: AbortController };
type Demand = Awaited<ReturnType<Runtime["demand"]>>;
const unavailable: Failure = { success: false, error: { code: "unavailable" } };

class SlotSelection {
  private latest: Build;
  private permission: Permit | undefined;
  private active: Boot | undefined;
  private candidate: AbortController | undefined;
  private flight = Promise.resolve();
  private attempted: string | undefined;
  private retry: Build | undefined;

  constructor(
    private readonly peer: Peer,
    private readonly data: SlotData,
    private readonly slot: Slot,
    private readonly grant: () => DevGrant,
    private readonly authorized: () => boolean,
    private readonly note: Note,
  ) {
    this.latest = slot.initial;
  }

  private report(build: Build, code: string) {
    this.note(`Dev · ${code} · ${this.slot.definition.pluginId} · ${build.id}`);
  }

  private async prepare(build: Build, latest: Build, permission: Permit, signal: AbortSignal) {
    try {
      this.report(build, "fetch");
      const { approvals: localApprovals, origin, packages } = this.data;
      const bytes = await this.peer.bytes(build, signal);
      permission.grant.check();
      if (signal.aborted || !this.authorized()) return;
      const binding = devBinding(this.slot.binding, origin, build);
      const approvals = [...localApprovals.filter(({ bindings }) => !bindings.length), { definition: this.slot.definition, bindings: [binding] }];
      const realm = await prepareRealm({ packages, approvals, binding, bytes, expiresAt: permission.grant.expiresAt }, signal);
      const candidate = { build, realm, controller: new AbortController() };
      if (signal.aborted || !this.authorized() || this.latest !== latest || Date.now() >= permission.grant.expiresAt) {
        await this.retire(candidate);
        return;
      }
      const previous = this.active;
      this.active = candidate;
      this.report(build, "selected");
      if (previous) await this.retire(previous);
    } catch (error) {
      if (Date.now() >= permission.grant.expiresAt) permission.grant.expire();
      if (!permission.signal.aborted) this.report(build, signal.aborted ? "cancelled" : error instanceof Error ? error.message : "activation-failed");
    }
  }

  private async retire(previous: Boot) {
    previous.controller.abort(new DevStop("replaced"));
    const closed = await previous.realm.retire();
    this.report(previous.build, closed ? "retired" : "detached");
  }

  private schedule() {
    this.flight = this.flight.then(async () => {
      const { latest, permission } = this;
      if (!permission || permission.signal.aborted || !this.authorized() || Date.now() >= permission.grant.expiresAt) return;
      const build = this.retry ?? latest;
      if (build.id === this.attempted || build.id === this.active?.build.id) return;
      this.retry = undefined;
      this.attempted = build.id;
      const next = new AbortController();
      this.candidate = next;
      try {
        await this.prepare(build, latest, permission, AbortSignal.any([next.signal, permission.signal]));
      } finally {
        this.candidate = undefined;
      }
    });
    return this.flight;
  }

  async demand(): Promise<Demand> {
    const grant = this.grant();
    grant.check();
    if (!this.authorized()) return unavailable;
    if (!this.permission) {
      const controller = new AbortController();
      this.permission = { grant, controller, signal: AbortSignal.any([controller.signal, grant.signal]) };
    }
    const permission = this.permission;
    if (!this.active) await this.schedule();
    grant.check();
    permission.signal.throwIfAborted();
    return this.active && this.authorized() ? { success: true, data: undefined } : unavailable;
  }

  async invoke(title: string, context: InvocationContext): Promise<Invocation> {
    const { active, permission } = this;
    if (!active || !permission || !this.authorized() || context.cancellation.cancelled) return unavailable;
    permission.grant.check();
    const deadline = Date.now() + bridgeBudget;
    const timer = AbortSignal.timeout(bridgeBudget);
    const signal = AbortSignal.any([permission.signal, active.controller.signal, timer]);
    const reply = await active.realm.invoke(title, signal);
    permission.grant.check();
    permission.signal.throwIfAborted();
    active.controller.signal.throwIfAborted();
    if (!this.authorized() || context.cancellation.cancelled || active !== this.active) return unavailable;
    if (reply?.kind === "expired") {
      permission.grant.expire();
      permission.grant.check();
    }
    if (reply?.kind === "timeout" || timer.aborted || Date.now() >= deadline) {
      const reason = new DevStop("timeout");
      this.report(active.build, reason.message);
      void this.revoke(reason);
      this.retry = active.build;
      throw reason;
    }
    return reply?.kind === "invoked" ? reply.outcome : unavailable;
  }

  publication(build: Build) {
    if (build.id === this.latest.id) return;
    this.latest = build;
    this.retry = undefined;
    this.candidate?.abort();
    void this.schedule();
  }

  revoke(reason: DevStop) {
    this.permission?.controller.abort(reason);
    this.permission = undefined;
    this.retry = undefined;
    this.attempted = undefined;
    const previous = this.active;
    this.active = undefined;
    if (previous) this.flight = Promise.all([this.flight, this.retire(previous)]).then(() => undefined);
    return this.flight;
  }
}

function followPeer(peer: Peer, apply: (name: string, build: Build) => void, signal: AbortSignal, disconnected: () => Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  async function poll(cursor: number) {
    if (signal.aborted) return;
    try {
      const batch = await peer.changes(cursor, signal);
      if (signal.aborted) return;
      for (const { name, build } of batch.changes) apply(name, build);
      timer = setTimeout(() => void poll(batch.cursor), 300);
    } catch {
      if (!signal.aborted) await disconnected();
    }
  }
  return poll;
}

export function selections(peer: Peer, data: SlotData, slots: readonly Slot[], session: Session, grant: () => DevGrant, note: Note) {
  const lifetime = new AbortController();
  const authorized = () => !lifetime.signal.aborted && session.canRun(localContext, session.invocation());
  const entries = slots.map((slot) => ({ slot, selection: new SlotSelection(peer, data, slot, grant, authorized, note) }));
  const find = (provider: Parameters<Runtime["demand"]>[0]) => entries.find(({ slot }) => sameCapability(slot.provider, provider))?.selection;
  const runtime: Pick<Runtime, "demand" | "invoke"> = {
    async demand(provider, cancellation) {
      lifetime.signal.throwIfAborted();
      if (cancellation.cancelled) return unavailable;
      return find(provider)?.demand() ?? unavailable;
    },
    async invoke(provider, title, context) {
      lifetime.signal.throwIfAborted();
      if (!isTitleInput(title) || !session.canRun(localContext, context)) return unavailable;
      return find(provider)?.invoke(title, context) ?? unavailable;
    },
  };
  const revoke = (reason: DevStop) => Promise.all(entries.map(({ selection }) => selection.revoke(reason)));
  const close = async (reason = new DevStop("disconnected")) => {
    lifetime.abort(reason);
    await revoke(reason);
  };
  const follow = followPeer(
    peer,
    (name, build) => {
      entries.find(({ slot }) => slot.definition.pluginId === name)?.selection.publication(build);
    },
    lifetime.signal,
    async () => {
      note(new DevStop("disconnected").message);
      await close();
    },
  );
  return {
    runtime,
    roleChanged() {
      if (!authorized()) void revoke(new DevStop("revoked"));
    },
    revoke,
    close,
    follow,
  };
}
