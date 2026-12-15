import { refreshGallery } from "./gallery.js";

let calls = 0;
let publications = 0;
const view = {
  canRead: () => true,
  isCurrent: () => true,
  async loadAllThemes() {
    calls++;
  },
  showLoaded() {
    publications++;
  },
};

async function unavailable(request: Promise<void>) {
  try {
    await request;
  } catch (error) {
    if (error instanceof Error && error.message === "unavailable") return;
    throw error;
  }
  throw new Error("Expected unavailable");
}

const owner = new AbortController();
await unavailable(refreshGallery({ ...view, canRead: () => false }, owner.signal));
await refreshGallery(view, owner.signal);
const started = Promise.withResolvers<void>();
const pending = Promise.withResolvers<void>();
const stale = unavailable(
  refreshGallery(
    {
      ...view,
      loadAllThemes() {
        calls++;
        started.resolve();
        return pending.promise;
      },
    },
    owner.signal,
  ),
);
await started.promise;
owner.abort();
await stale;
pending.resolve();
if (calls !== 2 || publications !== 1) throw new Error("Unexpected dispatch, retry or stale publication");
console.log("PASS: one gallery refresh published; denial and pending abort checked");
