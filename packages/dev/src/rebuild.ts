import { type Plugin, snapshot } from "./plugins.js";
import { produce } from "./producer.js";

export type Watched = { plugin: Plugin; stamp: string; error: string | undefined };

export function failure(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  return Array.from(text.slice(0, 1000), (character) => {
    const code = character.charCodeAt(0);
    return (code < 32 && code !== 10) || code === 127 ? " " : character;
  }).join("");
}

function warn(state: Watched, cause: unknown): void {
  const error = failure(cause);
  if (state.error !== error) console.error(`[${state.plugin.metadata.name}] ${error}`);
  state.error = error;
}

export async function update(state: Watched, build = produce): Promise<{ name: string; source: string | null } | undefined> {
  const { plugin } = state;
  const read = () => snapshot(plugin).catch((cause: unknown) => warn(state, cause));
  const input = await read();
  if (!input || input.stamp === state.stamp) return;
  const source = await build(plugin, input).catch((cause: unknown) => {
    warn(state, cause);
    return null;
  });
  const current = await read();
  if (current && current.stamp !== input.stamp) {
    warn(state, "Source changed during build; waiting for next stable snapshot");
  }
  // Only a stable success or failure consumes an attempt at this stamp.
  const stable = current?.stamp === input.stamp;
  if (stable) {
    state.stamp = input.stamp;
    if (source !== null) state.error = undefined;
  }
  return { name: plugin.metadata.name, source: stable ? source : null };
}
