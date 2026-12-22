import type { Customer, Lookup } from "../authoring/contracts.ts";
import type { Handler } from "../authoring/definitions.ts";
import { records } from "../authoring/records.ts";

export const checked: Handler<Lookup, Customer> = records;
