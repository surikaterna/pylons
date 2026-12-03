import { createHash } from "node:crypto";
import { parsePluginDefinition } from "@pylons/contracts";
import { type Metadata, object } from "./plugins.js";

export const artifactLimit = 512 * 1024;
const retainedBuilds = 48;
const retainedChanges = 128;

type Build = { id: string; url: string; bytes: number };
export type Publication = { metadata: Metadata; source?: string };
type Current = { metadata: Metadata; build?: Build; attempts: number };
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

  constructor(initial: Publication[]) {
    for (const { metadata, source } of initial) {
      if (source === undefined) {
        this.current.set(metadata.name, { metadata, attempts: 0 });
        continue;
      }
      const build = dataFor(source);
      this.artifacts.set(build.id, source);
      this.current.set(metadata.name, { metadata, build, attempts: 1 });
    }
  }

  report(name: string, source: string | null): void {
    const row = this.current.get(name);
    if (!row?.build) throw new Error(`Unknown executable plugin: ${name}`);
    row.attempts++;
    if (source === null) return;
    const build = dataFor(source);
    if (build.id === row.build.id) return;
    if (this.changes.length >= retainedChanges || (!this.artifacts.has(build.id) && this.artifacts.size >= retainedBuilds)) {
      console.error(`[${name}] Session retention limit reached; restart to publish more builds`);
      return;
    }
    this.artifacts.set(build.id, source);
    row.build = build;
    this.changes.push({ cursor: this.changes.length + 1, name, build });
  }

  catalog() {
    const plugins = [...this.current.values()].map(({ metadata, build, attempts }) => ({ ...metadata, build, attempts }));
    return { cursor: this.changes.length, plugins };
  }

  since(cursor: number) {
    if (cursor > this.changes.length) return undefined;
    return { cursor: this.changes.length, changes: this.changes.slice(cursor) };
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
