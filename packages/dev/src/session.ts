import { createHash } from "node:crypto";
import { parsePluginDefinition } from "@pylons/contracts";
import { type Metadata, object } from "./plugins.js";

export const artifactLimit = 512 * 1024;
const retainedBuilds = 48;
const retainedChanges = 128;

type Build = { id: string; url: string; bytes: number };
export type Publication = { metadata: Metadata; source?: string };
type Current = { metadata: Metadata; build?: Build; attempts: number; publishedAt?: number };
type Change = { cursor: number; name: string; build: Build };

export const artifactPath = /^\/artifacts\/([a-f0-9]{64})\.js$/;

function dataFor(source: string): Build {
  const id = createHash("sha256").update(source).digest("hex");
  return { id, url: `/artifacts/${id}.js`, bytes: Buffer.byteLength(source) };
}

export class Session {
  private readonly current = new Map<string, Current>();
  private readonly artifacts = new Map<string, string>();
  private readonly changes: Change[] = [];
  private head = 0;

  constructor(initial: Publication[]) {
    for (const { metadata, source } of initial) {
      if (source === undefined) {
        this.current.set(metadata.name, { metadata, attempts: 0 });
        continue;
      }
      const build = dataFor(source);
      this.artifacts.set(build.id, source);
      this.current.set(metadata.name, { metadata, build, attempts: 1, publishedAt: 0 });
    }
  }

  report(name: string, source: string | null): void {
    const row = this.current.get(name);
    if (!row?.build) throw new Error(`Unknown executable plugin: ${name}`);
    row.attempts++;
    if (source === null) return;
    const build = dataFor(source);
    if (build.id === row.build.id) return;
    if (this.head === Number.MAX_SAFE_INTEGER) throw new Error("Devhost cursor exhausted");
    this.artifacts.set(build.id, source);
    row.build = build;
    row.publishedAt = ++this.head;
    this.trimArtifacts();
    this.changes.push({ cursor: this.head, name, build });
    if (this.changes.length > retainedChanges) this.changes.shift();
  }

  private trimArtifacts() {
    if (this.artifacts.size <= retainedBuilds) return;
    const pinned = new Set([...this.current.values()].map(({ build }) => build?.id));
    // At most one new body per report, and at most 12 current bodies.
    for (const id of this.artifacts.keys()) {
      if (pinned.has(id)) continue;
      this.artifacts.delete(id);
      return;
    }
  }

  catalog() {
    const plugins = [...this.current.values()].map(({ metadata, build, attempts, publishedAt }) => ({
      ...metadata,
      build: build && { ...build, publishedAt },
      attempts,
    }));
    return { cursor: this.head, plugins };
  }

  since(cursor: number) {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > this.head) return "invalid-cursor";
    const floor = this.head - this.changes.length;
    if (cursor < floor) return "cursor-expired";
    return { cursor: this.head, changes: this.changes.slice(cursor - floor) };
  }

  artifact(id: string) {
    return this.artifacts.get(id);
  }
}

function validSource(value: unknown): value is string {
  return typeof value === "string" && Buffer.byteLength(value) <= artifactLimit;
}

function publication(value: unknown): value is Publication {
  if (!object(value) || !object(value.metadata)) return false;
  const { name, version, definition } = value.metadata;
  const parsed = parsePluginDefinition(definition);
  if (!parsed.success || name !== parsed.data.identity.pluginId || version !== parsed.data.identity.definitionVersion) return false;
  return parsed.data.extensions.length === 0 ? value.source === undefined : validSource(value.source);
}

export function bootstrap(value: unknown): Publication[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 12 || !value.every(publication)) throw new Error("Invalid initial IPC state");
  return value;
}

export function report(value: unknown): { name: string; source: string | null } {
  if (!object(value) || typeof value.name !== "string" || (value.source !== null && !validSource(value.source))) throw new Error("Invalid IPC report");
  return { name: value.name, source: value.source };
}
