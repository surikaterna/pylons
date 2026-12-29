import { createRoot } from "react-dom/client";
import { Customer } from "./Customer";
import { start } from "./services";

type Services = Awaited<ReturnType<typeof start>>;

async function schedule({ records }: Services, digest: string) {
  try {
    await records.schedule(digest);
  } catch (error) {
    if (records.stopped()) throw error;
    console.error(error);
  }
}

const hot = import.meta.hot;

async function mount(container: Element) {
  let latest: string | undefined;
  let running: Services | undefined;
  let root: ReturnType<typeof createRoot> | undefined;
  let closing: Promise<void> | undefined;
  let subscribed = true;
  function detach() {
    if (subscribed) hot?.off("customer:records", update);
    subscribed = false;
  }
  function update(digest?: unknown) {
    if (typeof digest !== "string") throw Error("Missing records digest");
    latest = digest;
    if (!running) return;
    void schedule(running, digest).catch((error: unknown) => {
      detach();
      console.error(error);
    });
  }
  function close() {
    closing ??= Promise.resolve().then(shutdown);
    return closing;
  }
  async function shutdown() {
    window.removeEventListener("pagehide", close);
    hot?.off("customer:reload", reload);
    detach();
    try {
      root?.unmount();
    } finally {
      await running?.close();
    }
  }
  hot?.on("customer:records", update);
  try {
    const initial = await (await fetch("/records/latest")).text();
    running = await start(latest ?? initial, (url) => import(/* @vite-ignore */ url));
    if (latest) await schedule(running, latest);
    root = createRoot(container);
    root.render(<Customer {...running.screen} />);
    return { root, services: running, close };
  } catch (error) {
    await close();
    throw error;
  }
}

declare global {
  var customerFixture: Awaited<ReturnType<typeof mount>>;
}

const container = document.querySelector("main");
if (!container) throw Error("Missing fixture root");
const ready = mount(container);
let requested = false;
async function reload() {
  if (requested) return;
  requested = true;
  try {
    const fixture = await ready;
    await fixture.close();
    if (fixture.services.records.stopped()) throw Error("Unconfirmed records retirement");
    location.reload();
  } catch (error) {
    console.error("Host reload blocked", error);
  }
}
hot?.on("customer:reload", reload);
globalThis.customerFixture = await ready;
window.addEventListener("pagehide", customerFixture.close, { once: true });
