import type { PlanSource } from "@pylons/contracts";
import { MetadataReader } from "./transport.js";
import type { HttpSourceOptions } from "./types.js";

export function createHttpPlanSource(options: HttpSourceOptions): PlanSource {
  const reader = new MetadataReader(options);
  return {
    read(context, cancellation) {
      return reader.read(
        { kind: "plan", context },
        cancellation,
        (plan) => plan,
        (code) => (code === "not-found" ? "unavailable" : code),
      );
    },
  };
}
