import { type Details, type Selection, startChooser } from "../selection.ts";
import { CustomerSession } from "../session.ts";
import { projection } from "./views.tsx";

type Mode = "feed" | "retained" | "projected";
type Owner = Awaited<ReturnType<CustomerSession["replace"]>>;

function direct(open: () => Details) {
  const reader = open();
  return {
    async next() {
      const item = await reader.next();
      if (item.done) throw Error("early completion");
      return item.value;
    },
    close: () => reader.return(),
  };
}

function projected(open: () => Details) {
  const view = projection(open);
  let pending = Promise.withResolvers<Selection>();
  const unsubscribe = view.subscribe(() => {
    const snapshot = view.snapshot();
    if (!snapshot) throw Error("unexpected disconnect");
    pending.resolve(snapshot);
  });
  return {
    async next() {
      const value = await pending.promise;
      pending = Promise.withResolvers<Selection>();
      return value;
    },
    close() {
      unsubscribe();
      if (view.size() || view.snapshot()) throw Error("projection leaked");
    },
  };
}

function connect(owner: Owner, mode: Mode) {
  const open = mode === "projected" ? projected : direct;
  const readers = [open(owner.details), open(owner.details)];
  return {
    async observe(id: number, revision: number, write = false) {
      const ready = readers.map((reader) => reader.next());
      if (write) owner.chooser.select(2);
      for (const value of await Promise.all(ready)) {
        if (value.customerId !== id || value.revision !== revision) throw Error("incorrect selection");
      }
    },
    async disconnect() {
      await Promise.all(readers.map((reader) => reader.close()));
      const counts = owner.counts();
      if (counts.readers || counts.listeners || counts.acquired !== 2 || counts.returned !== 2) throw Error("reader leaked");
      return counts;
    },
  };
}

async function initialize(mode: Mode) {
  const scope = { tenant: "A", incarnation: Symbol(), workspace: "orders", logicalOwner: "chooser", schema: 1 };
  const session = mode === "feed" ? undefined : new CustomerSession();
  let feed: ReturnType<typeof startChooser> | undefined;
  async function replace() {
    if (session) return session.replace(scope);
    feed?.dispose();
    await feed?.finishRetirement();
    feed = startChooser();
    return feed;
  }
  let pair = connect(await replace(), mode);
  await pair.observe(1, 0);
  return {
    update: () => pair.observe(2, 1, true),
    async reconnect() {
      const counts = await pair.disconnect();
      pair = connect(await replace(), mode);
      await pair.observe(session ? 2 : 1, session ? 1 : 0);
      return counts;
    },
    async close() {
      const counts = await pair.disconnect();
      session?.close();
      feed?.dispose();
      return counts;
    },
  };
}

const batch = 1000;
async function sample(mode: Mode) {
  const slots = [];
  const start = performance.now();
  for (let i = 0; i < batch; i++) slots.push(await initialize(mode));
  const initialized = performance.now();
  for (const slot of slots) await slot.update();
  const updated = performance.now();
  const cleanup: ReturnType<Owner["counts"]>[] = [];
  for (const slot of slots) cleanup.push(await slot.reconnect());
  const connected = performance.now();
  for (const slot of slots) cleanup.push(await slot.close());
  const sum = (key: keyof (typeof cleanup)[number]) => cleanup.reduce((total, counts) => total + counts[key], 0);
  const us = (ms: number) => Math.round(ms * 1000) / batch;
  return {
    mode,
    init: us(initialized - start),
    update: us(updated - initialized),
    reconnect: us(connected - updated),
    acquired: sum("acquired"),
    returned: sum("returned"),
    readers: sum("readers"),
    listeners: sum("listeners"),
  };
}

async function measure() {
  const rows = [];
  const order: Mode[] = ["feed", "retained", "projected"];
  for (let round = -6; round < 30; round++) {
    for (const mode of order) {
      const result = await sample(mode);
      if (round >= 0) rows.push(result);
    }
    order.push(...order.splice(0, 1));
  }
  return { batch, rows };
}

declare global {
  interface Window {
    measure: typeof measure;
  }
}
window.measure = measure;
