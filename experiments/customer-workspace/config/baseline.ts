import type { Capability } from "@pylons/contracts";
import { records } from "../authoring/records.ts";
import { factory } from "../authoring/runtime/adapter.ts";
import { guards } from "../authoring/runtime/guards.ts";

export function baseline(capability: Capability, trace: string[]) {
  return factory(capability, guards["customers.records"], records, trace);
}
