import slugifyTitle from "../../fixtures/slugify-title.package.json" with { type: "json" };
import { defineAction, invalidInput } from "../providers.js";
import { slugContract } from "./contract.js";
import { generateSlug } from "./generate-slug.js";

export const factory = defineAction(slugifyTitle, slugContract, (title) => generateSlug(title) || invalidInput);
