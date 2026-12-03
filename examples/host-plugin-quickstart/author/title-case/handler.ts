import { isTitleInput, isTitleOutput } from "../../title-contract.js";
import { defineAction, invalidInput } from "../providers.js";
import declaration from "./title-case.package.json" with { type: "json" };

export const contract = { input: isTitleInput, output: isTitleOutput };

export const factory = defineAction(declaration, contract, (title) => {
  const result = title
    .trim()
    .toLowerCase()
    .replace(/(^|\s)\p{L}/gu, (initial) => initial.toUpperCase());
  return isTitleOutput(result) ? result : invalidInput;
});
