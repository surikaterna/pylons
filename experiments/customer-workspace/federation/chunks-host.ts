import * as React from "react";
import * as runtime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import type { cardPins } from "./chunks-build.js";
import { insert, readScript } from "./delivery.js";

type Pins = typeof cardPins;
declare const CARD_APPROVALS: Pins;
type Pin = Pins[number];
type Checked = { blob: Blob; integrity: string; id: number };

declare global {
  interface Window {
    chunksProbe: typeof probe;
    loadApprovedCardChunk(id: number): Promise<void>;
    webpackChunkcard?: unknown[];
  }
}

const controller = new AbortController();
const { signal } = controller;
const trace: { scripts: number[]; revoked: number; clicks: number; failure: string; rejected: number } = {
  scripts: [],
  revoked: 0,
  clicks: 0,
  failure: "",
  rejected: 0,
};
const main = document.body.appendChild(document.createElement("main"));
const root = createRoot(main);

function read(pin: Pin) {
  return readScript(`/card/${pin.file}`, pin, signal);
}

function execute(script: Checked) {
  return insert(script, signal, trace);
}

function bridge(detail: Pins[3]) {
  let expected: Checked | undefined;
  let ready = false;
  let pending: Promise<void> | undefined;
  function load(id: number) {
    if (expected && expected.id === id) {
      const child = expected;
      expected = undefined;
      return execute(child);
    }
    if (!ready || !trace.clicks || id !== detail.id || signal.aborted) return Promise.reject(Error("denied"));
    pending ??= read(detail)
      .then(execute)
      .catch((error: unknown) => {
        trace.failure = error instanceof Error ? error.message : "unknown";
        throw error;
      });
    return pending;
  }
  Object.defineProperty(window, "loadApprovedCardChunk", { value: load });
  return {
    allow(child: Checked) {
      expected = child;
    },
    enable() {
      ready = true;
      main.addEventListener(
        "click",
        (event) => {
          if (event.isTrusted && event.target === main.querySelector("button")) trace.clicks++;
        },
        { capture: true, signal },
      );
    },
  };
}

function eager(exports: unknown) {
  return { [React.version]: { eager: true, get: () => () => exports } };
}

async function start() {
  if (["card", "webpackChunkcard", "loadApprovedCardChunk"].some((key) => key in window)) throw Error("occupied");
  const [entry, customer, identity, detail] = CARD_APPROVALS;
  const gate = bridge(detail);
  const containerScript = await read(entry);
  const viewScript = await read(customer);
  const refsScript = await read(identity);
  await execute(containerScript);
  const container = window.card;
  if (!container || React.version !== "19.2.8") throw Error("container");
  await container.init({ react: eager(React), "react/jsx-runtime": eager(runtime) });
  gate.allow(refsScript);
  const refs = (await container.get("./identity"))();
  if (refs.useState !== React.useState || refs.jsx !== runtime.jsx) throw Error("identity");
  gate.allow(viewScript);
  const { Card } = (await container.get("./customer"))();
  if (!Card) throw Error("component");
  gate.enable();
  root.render(React.createElement(Card, { name: "Ada" }));
}

// The pinned async click handler cannot return its promise to the harness.
function rejection(event: PromiseRejectionEvent) {
  const reason: unknown = event.reason;
  if (!trace.failure || !(reason instanceof Error) || reason.name !== "ChunkLoadError" || !reason.message.startsWith("Loading chunk 844 failed.")) return;
  trace.rejected++;
  event.preventDefault();
}
window.addEventListener("unhandledrejection", rejection);

function cancel() {
  controller.abort(Error("cancelled"));
}

const probe = {
  start,
  get trace() {
    return structuredClone(trace);
  },
  cancel,
  close() {
    cancel();
    window.removeEventListener("unhandledrejection", rejection);
    root.unmount();
    main.remove();
  },
};
window.chunksProbe = probe;
