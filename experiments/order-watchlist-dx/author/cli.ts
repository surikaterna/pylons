import type { CallCommand } from "./watchlist.generated.ts";

export async function reviewOrder(call: CallCommand, orderId: string) {
  const watched = await call("watch", { orderId });
  const repeated = await call("watch", { orderId });
  const reviewed = await call("markReviewed", orderId);
  return { watched, repeated, reviewed };
}
