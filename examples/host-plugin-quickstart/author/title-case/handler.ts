import { defineAction } from "../providers.js";
import { contract } from "./contract.js";
import { convertTitle } from "./convertTitle.js";
import declaration from "./package.json" with { type: "json" };

export const factory = defineAction(declaration, contract, convertTitle);
