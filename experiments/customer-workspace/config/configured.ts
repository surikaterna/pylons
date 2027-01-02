import type { Capability, PluginFactory } from "@pylons/contracts";
import { records } from "../authoring/records.ts";
import { factory } from "../authoring/runtime/adapter.ts";
import { guards } from "../authoring/runtime/guards.ts";
import { customerValidator } from "./validate.ts";

export function configured(capability: Capability, trace: string[], schema: unknown): PluginFactory {
  const validate = customerValidator(schema);
  return {
    async activate(scope) {
      let current = validate.effective(scope.configuration.values);
      const guarded = factory(
        capability,
        guards["customers.records"],
        async (input) => {
          const { nameLimit, nameStyle } = current;
          const row = await records(input);
          return { ...row, name: row.name.slice(0, nameStyle === "initials" ? 1 : nameLimit) };
        },
        trace,
      );
      const started = await guarded.activate(scope);
      if (!started.success) return started;
      return {
        success: true,
        data: {
          cleanup: () => started.data.cleanup(),
          async replaceConfiguration(next) {
            const values = validate.effective(next.values);
            if (values.nameStyle !== current.nameStyle) return { kind: "restart-required" };
            current = values;
            return { kind: "applied", appliedRevision: next.revision };
          },
        },
      };
    },
  };
}
