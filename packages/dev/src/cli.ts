import { join } from "node:path";
import { type AuthorLayout, discover, type Plugin, snapshot } from "./plugins.js";
import { produce } from "./producer.js";
import { failure, update, type Watched } from "./rebuild.js";
import type { Publication } from "./session.js";

type Options = { root: string; inputs: string[]; list: boolean; origin?: string };
const usage = "Usage: bun packages/dev/src/cli.ts --root <dir> [--origin <HTTP origin>] [--list] <relative-dir-or-quoted-glob> ...";

function originFor(input: string): string {
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol) || input !== url.origin) throw new Error("--origin must be an exact HTTP(S) origin with no path");
  return input;
}

function options(args: string[]): Options {
  let root: string | undefined;
  let origin: string | undefined;
  let list = false;
  const inputs: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined) break;
    if (arg === "--list" && !list) list = true;
    else if ((arg === "--root" && root === undefined) || (arg === "--origin" && origin === undefined)) {
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
      if (arg === "--root") root = value;
      else origin = originFor(value);
    } else if (arg.startsWith("-")) throw new Error(`Unknown or repeated option: ${arg}`);
    else inputs.push(arg);
  }
  if (!root || inputs.length === 0 || inputs.length > 16) throw new Error(usage);
  return { root, inputs, list, ...(origin === undefined ? {} : { origin }) };
}

async function start(plugins: Plugin[], origin: string | undefined): Promise<void> {
  const subjects: Watched[] = [];
  const initial: Publication[] = [];
  for (const plugin of plugins) {
    if (plugin.metadata.definition.extensions.length === 0) {
      initial.push({ metadata: plugin.metadata });
      continue;
    }
    const input = await snapshot(plugin);
    initial.push({ metadata: plugin.metadata, source: await produce(plugin, input) });
    subjects.push({ plugin, stamp: input.stamp, error: undefined });
  }
  for (const { plugin, stamp } of subjects) {
    if ((await snapshot(plugin)).stamp !== stamp) throw new Error("Source changed during startup; restart with stable sources");
  }
  await watch(subjects, initial, origin);
}

async function watch(subjects: Watched[], initial: Publication[], origin: string | undefined): Promise<void> {
  let ready = false;
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "serve.ts"), ...(origin ? [origin] : [])], {
    stdout: "inherit",
    stderr: "inherit",
    ipc(message: unknown, worker) {
      if (message === "boot") worker.send(initial);
      if (message === "ready") ready = true;
    },
  });
  let stopping = false;
  const active = () => !stopping && child.exitCode === null && child.signalCode === null;
  const stop = () => {
    stopping = true;
    child.kill();
  };
  const sweep = async () => {
    for (const state of subjects) {
      if (!active()) return;
      const report = await update(state);
      if (report && active()) child.send(report);
    }
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const deadline = Date.now() + 5000;
    while (!ready && active() && Date.now() < deadline) await Bun.sleep(20);
    if (!ready && !stopping) throw new Error("HTTP worker did not become ready");
    while (active()) {
      await sweep();
      await Bun.sleep(250);
    }
    if (!stopping) throw new Error(`HTTP worker exited unexpectedly: ${child.exitCode ?? child.signalCode}`);
  } finally {
    stop();
    await child.exited;
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

async function run(args: string[], layout?: AuthorLayout): Promise<void> {
  if (Bun.version !== "1.4.2") throw new Error("Devhost requires Bun 1.4.2");
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  const { root, inputs, list, origin } = options(args);
  const plugins = await discover(root, inputs, layout);
  if (list) console.log(JSON.stringify({ plugins: plugins.map(({ metadata }) => metadata) }));
  else await start(plugins, origin);
}

export async function launch(args: string[], layout?: AuthorLayout): Promise<void> {
  try {
    await run(args, layout);
  } catch (cause) {
    console.error(failure(cause));
    process.exitCode = 1;
  }
}

if (import.meta.main) await launch(process.argv.slice(2));
