import { plugin as alternate } from "./alternate.ts";
import type { Customer, Lookup, Proposal, Rename } from "./contracts.ts";
import type { Handler } from "./definitions.ts";
import { defineAction, definePlugin, defineService, defineTheme, defineView } from "./ghost.ts";
import { historyRecords } from "./historyRecords.ts";
import { plugin } from "./plugin.ts";
import { records } from "./records.ts";
import { rename } from "./rename.ts";

const lookup = plugin.services[0];
const action = plugin.contributions[3];
const metadata = { id: "small", name: "One service", version: "1.0.0" };
const missing = defineView({ id: "combined", title: "Combined", requires: ["records", "missing"] });
// @ts-expect-error Every requirement must be declared in this plugin.
definePlugin({ ...metadata, services: [lookup], contributions: [missing] });
// @ts-expect-error A different plugin's services do not count.
definePlugin({ ...metadata, services: [], contributions: [alternate.contributions[0]] });
// @ts-expect-error Views need host-rendered titles.
defineView({ id: "details", requires: ["records"] });
// @ts-expect-error Views cannot run code.
defineView({ id: "details", title: "Details", requires: ["records"], handler: records });
// @ts-expect-error Startup is not a view field.
defineView({ id: "details", title: "Details", requires: ["records"], startup: true });
// @ts-expect-error Services cannot declare view requirements.
defineService({ id: "records", handler: records, requires: ["historyRecords"] });
// @ts-expect-error Themes are metadata only.
defineTheme({ id: "ink", tokens: { surface: "white", foreground: "black", accent: "blue" }, handler: rename });
// @ts-expect-error Actions do not supply theme tokens.
defineAction({ id: "rename", handler: rename, tokens: {} });
// @ts-expect-error Services must return promises.
defineService({ id: "count", handler: () => 3 });
// @ts-expect-error Actions must return promises.
defineAction({ id: "rename", handler: () => ({ proposedName: "Ada" }) });

lookup.handler satisfies Handler<Lookup, Customer>;
action.handler satisfies Handler<Rename, Proposal>;
alternate.services[0].handler satisfies () => Promise<number>;
alternate.contributions[1].handler satisfies Handler<number, string>;
// @ts-expect-error History is not a customer result.
historyRecords satisfies Handler<Lookup, Customer>;
// @ts-expect-error A lookup does not supply a rename payload.
void action.handler({ id: "1", name: "Ada" });
// @ts-expect-error Lookup IDs are strings.
void lookup.handler({ id: 1 });
// @ts-expect-error A rename proposes a name, not a write acknowledgement.
rename satisfies Handler<Rename, { revision: number }>;
