import { count } from "./count.ts";
import { formatCount } from "./formatCount.ts";
import { defineAction, definePlugin, defineService, defineView } from "./ghost.ts";

export const plugin = definePlugin({
  id: "counter",
  name: "Counter",
  version: "1.0.0",
  services: [defineService({ id: "count", startup: true, handler: count })],
  contributions: [defineView({ id: "summary", title: "Summary", requires: ["count"] }), defineAction({ id: "formatCount", handler: formatCount })],
});
