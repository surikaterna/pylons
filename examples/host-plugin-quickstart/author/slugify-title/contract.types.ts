import { defineAction } from "../providers.js";
import { slugContract } from "./contract.js";
import slugifyTitle from "./package.json" with { type: "json" };

// @ts-expect-error V2 supplies the title string, not a v1 request record.
defineAction(slugifyTitle, slugContract, async ({ title }: { title: string }) => title);
// @ts-expect-error V2 requires a bare string result, not a v1 response record.
defineAction(slugifyTitle, slugContract, async (title) => ({ slug: title }));
