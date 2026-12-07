import { launch } from "../src/cli.js";

await launch(process.argv.slice(2), {
  entry: "handler.ts",
  sharedSources: ["author/providers.ts", "title-contract.ts"],
});
