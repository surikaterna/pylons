import * as React from "react";
import * as runtime from "react/jsx-runtime";
import { createRoot, type Root } from "react-dom/client";
import { type Checked, insert, readScript } from "./delivery.js";

type Plugin = "card" | "search";
type Library = { label(name: string): string };
type Contribution = { id: "labelProvider"; scope: string; key: string; version: string; sha256: string };
type Asset = Plugin | Contribution["id"];
export type Trusted = {
  pins: Record<Asset, { bytes: number; sha256: string }>;
  provider?: Contribution;
  consumers: Record<Plugin, { scope: string; requires: { key: string; requiredVersion: string }[] }>;
};
type Share = { eager: boolean; get(): () => unknown };
type Scope = Record<string, Record<string, Share>>;
type View = React.FunctionComponent<{ name: string }>;

declare global {
  interface Window {
    labelProvider?: Library;
    providerProbe: Session;
    discover: typeof discover;
  }
}

function eager(exports: unknown, version = React.version) {
  return { [version]: { eager: true, get: () => () => exports } };
}

function resolve(records: Trusted, host: Scope, plugin: Plugin) {
  const { provider, consumers, pins } = records;
  const { scope, requires } = consumers[plugin];
  if (!provider || scope !== "default" || provider.scope !== scope) throw Error("missing provider");
  if (provider.sha256 !== pins[provider.id].sha256) throw Error("unapproved");
  const external = requires.filter(({ key, requiredVersion }) => !Object.hasOwn(host, key) || !host[key]?.[requiredVersion]?.eager);
  const [need] = external;
  if (external.length !== 1 || need?.key !== provider.key || need.requiredVersion !== provider.version) throw Error("incompatible");
  return provider;
}

function loader(records: Trusted, realm: AbortController) {
  const host: Scope = { react: eager(React), "react/jsx-runtime": eager(runtime) };
  const scope = { ...host };
  const scripts: Asset[] = [];
  const identities: Plugin[] = [];
  const trace = { scripts, revoked: 0, identities, registrations: 0, inits: 0, gets: 0, factories: 0 };
  const insertions = new Map<Plugin, Promise<void>>();
  let reading: Promise<Checked<Asset>> | undefined;
  let providerInsertion: Promise<void> | undefined;
  let registered: Library | undefined;

  function read(id: Asset, signal: AbortSignal) {
    return readScript(`/${id}/entry.js`, { id, ...records.pins[id] }, signal);
  }

  function register(provider: Contribution) {
    const library = window[provider.id];
    if (typeof library?.label !== "function") throw Error("library");
    scope[provider.key] = eager(library, provider.version);
    trace.registrations++;
    return library;
  }

  async function prepare(plugin: Plugin, signal: AbortSignal) {
    const provider = resolve(records, host, plugin);
    reading ??= read(provider.id, realm.signal);
    const libraryScript = await waitForLibrary(reading, signal);
    signal.throwIfAborted();
    const consumer = insertions.has(plugin) ? undefined : await read(plugin, signal);
    signal.throwIfAborted();
    providerInsertion ??= insert(libraryScript, realm.signal, trace);
    await providerInsertion;
    signal.throwIfAborted();
    registered ??= register(provider);
    // An inserted script belongs to the realm, not to the demand that started it.
    if (consumer) insertions.set(plugin, insert(consumer, signal, trace));
    await insertions.get(plugin);
    signal.throwIfAborted();
    return registered;
  }

  return { prepare, trace, scope };
}

async function activate(source: ReturnType<typeof loader>, plugin: Plugin, signal: AbortSignal) {
  const { trace } = source;
  const library = await source.prepare(plugin, signal);
  signal.throwIfAborted();
  const container = window[plugin];
  if (!container) throw Error("container");
  trace.inits++;
  await container.init(source.scope);
  signal.throwIfAborted();
  trace.gets++;
  const identity = await container.get("./identity");
  signal.throwIfAborted();
  trace.factories++;
  const refs = identity();
  signal.throwIfAborted();
  if (refs.label !== library.label || refs.useState !== React.useState || refs.jsx !== runtime.jsx) throw Error("identity");
  trace.identities.push(plugin);
  trace.gets++;
  const customer = await container.get("./customer");
  signal.throwIfAborted();
  trace.factories++;
  const { Card, Search } = customer();
  signal.throwIfAborted();
  const view = plugin === "card" ? Card : Search;
  if (!view) throw Error("view");
  return view;
}

// A waiter can leave while the realm's shared fetch is still blocked.
async function waitForLibrary(reading: Promise<Checked<Asset>>, signal: AbortSignal) {
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", abort);
  try {
    return await Promise.race([reading, cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

class Session {
  private readonly views = new Map<Plugin, View>();
  private readonly roots = new Map<Plugin, { root: Root; main: HTMLElement }>();
  private readonly demands = new Map<Plugin, AbortController>();
  private readonly realm = new AbortController();
  private readonly loader: ReturnType<typeof loader>;

  constructor(records: Trusted) {
    this.loader = loader(records, this.realm);
  }

  async demand(plugin: Plugin) {
    this.realm.signal.throwIfAborted();
    if (this.roots.has(plugin)) return;
    const pending = this.demands.get(plugin);
    if (pending && !pending.signal.aborted) throw Error("pending");
    const controller = new AbortController();
    this.demands.set(plugin, controller);
    const { signal } = controller;
    try {
      const view = this.views.get(plugin) ?? (await activate(this.loader, plugin, signal));
      signal.throwIfAborted();
      const main = document.body.appendChild(document.createElement("main"));
      const root = createRoot(main);
      if (signal.aborted) {
        root.unmount();
        main.remove();
        signal.throwIfAborted();
      }
      this.views.set(plugin, view);
      this.roots.set(plugin, { root, main });
      root.render(React.createElement(view, { name: "Ada" }));
    } finally {
      if (this.demands.get(plugin) === controller) this.demands.delete(plugin);
    }
  }

  retire(plugin: Plugin) {
    this.demands.get(plugin)?.abort(Error("cancelled"));
    const mounted = this.roots.get(plugin);
    mounted?.root.unmount();
    mounted?.main.remove();
    this.roots.delete(plugin);
  }

  get state() {
    return structuredClone({ ...this.loader.trace, cached: this.views.size, pending: this.demands.size, mounted: this.roots.size });
  }

  close() {
    this.realm.abort(Error("cancelled"));
    for (const plugin of this.demands.keys()) this.retire(plugin);
    for (const plugin of this.roots.keys()) this.retire(plugin);
  }
}

function discover(records: Trusted) {
  if (window.providerProbe || Object.keys(records.pins).some((key) => key in window)) throw Error("occupied");
  const probe = new Session(records);
  window.providerProbe = probe;
  return probe;
}

window.discover = discover;
