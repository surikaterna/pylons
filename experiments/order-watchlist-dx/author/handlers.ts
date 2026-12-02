import type { Handlers } from "./watchlist.generated.ts";

export const handlers = {
  watch(draft, { orderId }) {
    if (draft.rows.some((row) => row.orderId === orderId)) return;
    draft.rows.push({ orderId, reviewed: false });
  },
  markReviewed(draft, orderId) {
    const row = draft.rows.find((row) => row.orderId === orderId);
    if (row) row.reviewed = true;
  },
  unwatch(draft, { orderId }) {
    const index = draft.rows.findIndex((row) => row.orderId === orderId);
    if (index >= 0) draft.rows.splice(index, 1);
  },
  "orders.closed"(draft, input) {
    handlers.unwatch(draft, input);
  },
} satisfies Handlers;
