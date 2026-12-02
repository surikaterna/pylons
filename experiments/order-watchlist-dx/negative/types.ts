import type { CallCommand, DeliverEvent, Handlers } from "../watchlist.generated.ts";

export function rejectedCalls(call: CallCommand, deliver: DeliverEvent) {
  // @ts-expect-error Unknown operation.
  void call("rewatch", { orderId: "ORDER-7" });
  // @ts-expect-error The order ID is a string.
  void call("watch", { orderId: 7 });
  // @ts-expect-error Scalar payloads belong to markReviewed, not watch.
  void call("watch", "ORDER-7");
  // @ts-expect-error The watch object payload is not valid for markReviewed.
  void call("markReviewed", { orderId: "ORDER-7" });
  // @ts-expect-error Tenant scope is never caller input.
  void call("watch", { orderId: "ORDER-7", tenantId: "tenant-b" });
  // @ts-expect-error CLI commands cannot raise host feed events.
  void call("orders.closed", { orderId: "ORDER-7" });
  // @ts-expect-error Host events cannot be delivered as commands.
  void deliver("unwatch", { orderId: "ORDER-7" });
}

export const invalidHandlers = {
  // @ts-expect-error Recipes must be synchronous and may not return a promise.
  async watch() {},
  // @ts-expect-error A recipe cannot return a replacement value.
  unwatch: () => ({}),
  markReviewed(draft, input) {
    // @ts-expect-error Only the declared state is present on the draft.
    draft.reviewed = true;
    // @ts-expect-error Input is inferred from this command's declaration.
    void input.id;
  },
  "orders.closed"() {},
} satisfies Handlers;
