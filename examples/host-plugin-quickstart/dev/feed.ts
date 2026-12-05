import { type Build, InvalidPeerRead, StalePeerRead, type trustedPeer } from "./peer.js";
import { DevStop } from "./stop.js";

type Peer = ReturnType<typeof trustedPeer>;
type Catalog = Awaited<ReturnType<Peer["catalog"]>>;
type Builds = ReadonlyMap<string, Build>;
type Consumer = {
  fence: () => void;
  validate: (catalog: Catalog) => Promise<Builds>;
  publish: (builds: Builds) => void;
  stop: (reason: DevStop) => Promise<void>;
};

function consistent(previous: Build, next: Build) {
  return previous.id !== next.id || (previous.bytes === next.bytes && previous.url === next.url);
}

function coherent(cursor: number, builds: Builds, catalog: Catalog, next: Builds) {
  if (catalog.cursor < cursor || builds.size !== next.size) return false;
  for (const [name, before] of builds) {
    const after = next.get(name);
    if (!after || !consistent(before, after)) return false;
    if (after.publishedAt === before.publishedAt ? after.id !== before.id : after.publishedAt <= cursor) return false;
  }
  return true;
}

function stopReason(error: unknown) {
  if (error instanceof DevStop) return error;
  return new DevStop(error instanceof InvalidPeerRead ? "snapshot" : "disconnected");
}

export class PeerFeed {
  private pollRequest: AbortController | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private recovering = false;

  constructor(
    private readonly peer: Peer,
    private snapshot: { cursor: number; builds: Builds },
    private readonly signal: AbortSignal,
    private readonly consumer: Consumer,
  ) {
    signal.addEventListener("abort", () => this.cancelPoll(), { once: true });
  }

  private cancelPoll() {
    clearTimeout(this.timer);
    const obsolete = this.pollRequest;
    this.pollRequest = undefined;
    obsolete?.abort();
  }

  private schedule() {
    this.timer = setTimeout(() => void this.poll(), 300);
  }

  private publish(cursor: number, builds: Builds) {
    this.snapshot = { cursor, builds };
    this.consumer.publish(builds);
  }

  private async recover(cause: StalePeerRead["code"]) {
    const { peer, signal, consumer } = this;
    const { cursor, builds } = this.snapshot;
    try {
      const catalog = await peer.catalog(signal);
      const next = await consumer.validate(catalog).catch(() => {
        throw new DevStop("authority");
      });
      if (signal.aborted) return;
      if ((cause === "cursor-expired" && catalog.cursor === cursor) || !coherent(cursor, builds, catalog, next)) throw new DevStop("snapshot");
      this.publish(catalog.cursor, next);
      this.schedule();
    } catch (error) {
      if (!signal.aborted) await consumer.stop(stopReason(error));
    } finally {
      this.recovering = false;
    }
  }

  resync(cause: StalePeerRead["code"]) {
    if (this.signal.aborted || this.recovering) return;
    this.recovering = true;
    this.cancelPoll();
    this.consumer.fence();
    void this.recover(cause);
  }

  async poll() {
    if (this.signal.aborted || this.recovering || this.pollRequest) return;
    const { cursor, builds } = this.snapshot;
    const request = new AbortController();
    this.pollRequest = request;
    try {
      const batch = await this.peer.changes(cursor, request.signal);
      if (request.signal.aborted) return;
      const next = new Map(builds);
      for (const { name, build, cursor: publishedAt } of batch.changes) {
        const previous = next.get(name);
        if (!previous) continue;
        if (previous.id === build.id) throw new DevStop("snapshot");
        next.set(name, { ...build, publishedAt });
      }
      for (const [name, previous] of builds) {
        const current = next.get(name);
        if (!current || !consistent(previous, current)) throw new DevStop("snapshot");
      }
      this.publish(batch.cursor, next);
      this.schedule();
    } catch (error) {
      if (request.signal.aborted) return;
      if (error instanceof StalePeerRead) this.resync(error.code);
      else await this.consumer.stop(stopReason(error));
    } finally {
      if (this.pollRequest === request) this.pollRequest = undefined;
    }
  }
}
