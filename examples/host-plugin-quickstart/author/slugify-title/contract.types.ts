import slugifyTitle from "../../fixtures/slugify-title.package.json" with { type: "json" };
import { defineAction } from "../providers.js";
import { slugContract } from "./contract.js";

// @ts-expect-error V2 supplies the title string, not a v1 request record.
defineAction(slugifyTitle, slugContract, ({ title }: { title: string }) => title);
// @ts-expect-error V2 requires a bare string result, not a v1 response record.
defineAction(slugifyTitle, slugContract, (title) => ({ slug: title }));
