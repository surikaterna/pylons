// biome-ignore assist/source/organizeImports: Keep manifest initialization first to preserve the approved MF bytes.
import slugifyTitle from "./package.json" with { type: "json" };
import { defineAction, invalidInput } from "../providers.js";
import { slugContract } from "./contract.js";
import { generateSlug } from "./generate-slug.js";

export const factory = defineAction(slugifyTitle, slugContract, (title) => generateSlug(title) || invalidInput);
