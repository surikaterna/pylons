import * as React from "react";
import * as runtime from "react/jsx-runtime";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { insert, readScript } from "./delivery.js";

declare const CARD_DIGEST: string;
declare global {
  interface Window {
    resources: typeof probe;
  }
}

const css = { id: "card.css", bytes: 229, sha256: "0dac7c97404211587dedc91739262aa97431c855583a633935f5e52da60ca72d" };
const png = { id: "card.png", bytes: 76, sha256: "a57d3665e2498d16486e3ccf1eb7ff9df6738839e471de7efd766d5ed71e36c0" };
const scripts: string[] = [];
const trace = { scripts, revoked: 0, published: 0, created: 0, released: 0 };
let owner: AbortController | undefined;
let activation: ReturnType<typeof activate> | undefined;

function eager(exports: unknown) {
  return { [React.version]: { eager: true, get: () => () => exports } };
}

// Once requested, checked code belongs to the realm, not to an individual mount.
async function activate() {
  if (Reflect.has(window, "card")) throw Error("occupied");
  const signal = new AbortController().signal;
  const entry = await readScript("/card/entry.js", { id: "card", bytes: 5035, sha256: CARD_DIGEST }, signal);
  await insert(entry, signal, trace);
  const container = window.card;
  if (!container) throw Error("container");
  await container.init({ react: eager(React), "react/jsx-runtime": eager(runtime) });
  const { Card } = (await container.get("./customer"))();
  if (!Card) throw Error("component");
  return Card;
}

async function whileWanted<T>(signal: AbortSignal, work: Promise<T>) {
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort);
  try {
    // Keep observing the losing promise even if the demand ends first.
    return await Promise.race([cancelled.promise, work]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function stage(signal: AbortSignal) {
  const sheet = await readScript(`/card/${css.id}`, css, signal);
  const raster = await readScript(`/card/${png.id}`, png, signal);
  const style = document.createElement("style");
  style.textContent = await sheet.blob.text();
  signal.throwIfAborted();
  const image = new Image();
  image.alt = "";
  const url = URL.createObjectURL(raster.blob.slice(0, png.bytes, "image/png"));
  trace.created++;
  signal.addEventListener("abort", () => {
    image.removeAttribute("src");
    URL.revokeObjectURL(url);
    trace.released++;
  });
  image.src = url;
  await whileWanted(signal, image.decode());
  signal.throwIfAborted();
  if (image.naturalWidth !== 2 || image.naturalHeight !== 2) throw Error("dimensions");
  return { style, image };
}

async function mount(afterDecode?: () => Promise<void>) {
  if (owner) throw Error("occupied");
  const demand = new AbortController();
  owner = demand;
  const { signal } = demand;
  try {
    const { style, image } = await stage(signal);
    await afterDecode?.();
    signal.throwIfAborted();
    activation ??= activate();
    const Card = await whileWanted(signal, activation);
    signal.throwIfAborted();
    const main = document.createElement("main");
    const target = document.createElement("div");
    main.attachShadow({ mode: "open" }).append(style, image, target);
    const root = createRoot(target);
    signal.addEventListener("abort", () => {
      root.unmount();
      main.remove();
      style.remove();
      image.remove();
    });
    flushSync(() => root.render(React.createElement(Card, { name: "Ada" })));
    signal.throwIfAborted();
    document.body.append(main);
    trace.published++;
  } catch (error) {
    if (owner === demand) withdraw();
    throw error;
  }
}

function withdraw() {
  owner?.abort(Error("cancelled"));
  owner = undefined;
}

const probe = { mount, withdraw, trace };
window.resources = probe;
