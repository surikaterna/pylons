import { defineAction, definePlugin, defineService, defineTheme, defineView } from "./ghost.ts";
import { historyRecords } from "./historyRecords.ts";
import { records } from "./records.ts";
import { rename } from "./rename.ts";
import { warmup } from "./warmup.ts";

export const plugin = definePlugin({
  id: "customers",
  name: "Customer workspace",
  version: "0.1.0",
  services: [
    defineService({ id: "records", handler: records }),
    defineService({ id: "historyRecords", handler: historyRecords }),
    defineService({ id: "warmup", startup: true, handler: warmup }),
  ],
  contributions: [
    defineView({ id: "details", title: "Customer details", requires: ["records"] }),
    defineView({ id: "history", title: "Name history", requires: ["historyRecords"] }),
    defineTheme({ id: "ink", tokens: { surface: "#ffffff", foreground: "#172033", accent: "#2648ad" } }),
    defineAction({ id: "rename", handler: rename }),
  ],
});
