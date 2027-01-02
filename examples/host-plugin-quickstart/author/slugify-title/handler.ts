import { defineAction } from "../providers.js";
import { slugContract } from "./contract.js";
import { generateSlug } from "./generateSlug.js";
import declaration from "./package.json" with { type: "json" };

export const factory = defineAction(declaration, slugContract, generateSlug);
