import * as React from "react";
import * as runtime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";

type Plugin = "card" | "search";
export type Approval = {
  plugin: Plugin;
  requires: { key: string; requiredVersion: string }[];
  provides: { key: string; version: string }[];
  bytes: number;
  digest: string;
  body: string;
};
type Share = { eager: boolean; get(): () => unknown };
type Scope = Record<string, Record<string, Share>>;
type References = { useState: typeof React.useState; jsx: typeof runtime.jsx; label: (name: string) => string };
type Container = {
  init(scope: Scope): Promise<void> | void;
  get(key: "./identity"): Promise<() => References>;
  get(key: "./customer"): Promise<() => { Card?: React.FunctionComponent<{ name: string }>; Search?: React.FunctionComponent }>;
};

declare global {
  interface Window {
    card?: Container;
    search?: Container;
    probe: typeof probe;
  }
}

function eager(exports: unknown) {
  return { [React.version]: { eager: true, get: () => () => exports } };
}

const host: Scope = { react: eager(React), "react/jsx-runtime": eager(runtime) };
const scope: Scope = { ...host };
const initialized: Plugin[] = [];
const scripts: Plugin[] = [];
const loaded = new Map<Plugin, Container>();

function plan(approved: Approval[], requests: Plugin[]) {
  const ordered = new Set<Approval>();
  const pending = new Set<Approval>();
  function visit(record: Approval) {
    if (ordered.has(record)) return;
    if (pending.has(record)) throw Error("cycle");
    pending.add(record);
    for (const { key, requiredVersion } of record.requires) {
      if (Object.hasOwn(host, key) && host[key]?.[requiredVersion]?.eager) continue;
      const candidates = approved.filter(({ provides }) => provides.some((item) => item.key === key && item.version === requiredVersion));
      const [provider] = candidates;
      if (!provider || candidates.length !== 1) throw Error("provider");
      if (provider !== record) visit(provider);
    }
    ordered.add(record);
    pending.delete(record);
  }
  for (const plugin of requests) {
    const record = approved.find((item) => item.plugin === plugin);
    if (!record) throw Error("unapproved");
    visit(record);
  }
  return [...ordered];
}

async function verify({ bytes, digest, body }: Approval) {
  if (bytes < 1 || bytes > 16384 || body.length !== 4 * Math.ceil(bytes / 3)) throw Error("size");
  const data = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
  if (data.length !== bytes) throw Error("size");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  if (btoa(String.fromCharCode(...hash)) !== digest) throw Error("integrity");
  return new Blob([data], { type: "text/javascript" });
}

async function initialize(record: Approval, blob: Blob) {
  const { plugin, digest } = record;
  const script = document.createElement("script");
  script.integrity = `sha256-${digest}`;
  script.src = URL.createObjectURL(blob);
  try {
    await new Promise<void>((resolve, reject) => {
      script.onload = () => resolve();
      script.onerror = () => reject(Error("script"));
      scripts.push(plugin);
      document.head.append(script);
    });
  } finally {
    script.remove();
    URL.revokeObjectURL(script.src);
  }
  const container = window[plugin];
  if (!container) throw Error("container");
  await container.init(scope);
  for (const { key, version } of record.provides) {
    if (!scope[key]?.[version]?.eager) throw Error("registration");
  }
  initialized.push(plugin);
  loaded.set(plugin, container);
}

async function request(plugin: Plugin) {
  const container = loaded.get(plugin);
  if (!container || container !== window[plugin]) throw Error("container changed");
  const refs = (await container.get("./identity"))();
  if (refs.useState !== React.useState || refs.jsx !== runtime.jsx || typeof refs.label !== "function") throw Error("host identity");
  const { Card, Search } = (await container.get("./customer"))();
  const component = plugin === "card" ? Card : Search;
  if (!component) throw Error("component");
  return { refs, component };
}

const root = createRoot(document.body.appendChild(document.createElement("main")));
let shared: References["label"] | undefined;
async function run(approved: Approval[], requests: Plugin[]) {
  const ordered = plan(approved, requests);
  for (const { plugin } of ordered) {
    if (!loaded.has(plugin) && plugin in window) throw Error("occupied");
  }
  // Admission is atomic even when the last consumer has bad bytes.
  const checked = await Promise.all(ordered.map(async (record) => ({ record, blob: await verify(record) })));
  for (const { record, blob } of checked) {
    if (!loaded.has(record.plugin)) await initialize(record, blob);
  }
  const views = [];
  for (const plugin of requests) {
    const { refs, component } = await request(plugin);
    if (shared && shared !== refs.label) throw Error("provider identity");
    shared = refs.label;
    views.push(React.createElement(component, { key: plugin, name: "Ada" }));
  }
  root.render(views);
}

const probe = { run, scripts, initialized, close: () => root.unmount() };
window.probe = probe;
