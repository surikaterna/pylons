import { EventEmitter, once } from "node:events";
import { type FSWatcher, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { UnmappedSourceError } from "./build.ts";
import type { Workspace } from "./host.ts";
import { publish } from "./save.ts";

type Published = Awaited<ReturnType<typeof publish>>;
type Outcome = Published | Error;

export class SourceWatch {
  private readonly watcher: FSWatcher;
  private readonly events = new EventEmitter();
  private timer: NodeJS.Timeout | undefined;
  private tail = Promise.resolve();
  private closed = false;
  private failure: Error | undefined;
  private remaining = 8;
  private active: { source: string; artifact: Published } | undefined;
  private latest: { source: string; result: Outcome } | undefined;
  private readonly host: Workspace;
  private readonly path: string;

  constructor(host: Workspace, path: string) {
    this.host = host;
    this.path = path;
    this.watcher = watch(dirname(path), (_, name) => {
      if (!this.closed && (!name || name === basename(path))) this.schedule();
    });
    this.watcher.on("error", (error) => this.fail(error));
  }

  private schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.tail = this.tail.then(() => this.refresh()).catch((error: unknown) => this.fail(error));
    }, 30);
  }

  private async refresh() {
    if (this.closed) return;
    const source = await readFile(this.path, "utf8");
    if (this.closed) return;
    const result = this.active?.source === source ? this.active.artifact : await this.stage(source);
    this.latest = { source, result };
    this.events.emit("settled");
  }

  private async stage(source: string): Promise<Outcome> {
    if (this.remaining-- <= 0) throw Error("watch trial exhausted");
    try {
      const artifact = await publish(this.host, this.path, source);
      this.active = { source, artifact };
      return artifact;
    } catch (error) {
      if (error instanceof UnmappedSourceError) return error;
      if (error instanceof Error && /^(compile TS\d+:|startup refused$)/.test(error.message)) return error;
      throw error;
    }
  }

  // Observation only: registering a wait never reads the file or schedules a build.
  async next(source: string) {
    const signal = AbortSignal.timeout(8000);
    while (!this.closed) {
      await once(this.events, "settled", { signal });
      if (this.latest?.source !== source || this.closed) continue;
      if (this.latest.result instanceof Error) throw this.latest.result;
      return this.latest.result;
    }
    throw this.failure ?? Error("watch closed");
  }

  private fail(error: unknown) {
    this.failure = error instanceof Error ? error : Error(String(error));
    this.stop();
  }

  private stop() {
    this.closed = true;
    this.watcher.close();
    clearTimeout(this.timer);
    this.events.emit("settled");
  }

  async close() {
    this.stop();
    await this.tail;
    if (this.failure) throw this.failure;
  }
}
