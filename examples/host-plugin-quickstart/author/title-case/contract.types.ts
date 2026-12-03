import type { PluginFactory } from "@pylons/contracts";
import { defineAction } from "../providers.js";
import { contract, factory } from "./handler.js";
import declaration from "./title-case.package.json" with { type: "json" };

export const typedFactory: PluginFactory = factory;

// @ts-expect-error The actual author contract takes a v2 string, not a v1 record.
defineAction(declaration, contract, ({ title }: { title: string }) => title);
// @ts-expect-error A result record is not a v2 string.
defineAction(declaration, contract, (title) => ({ title }));
