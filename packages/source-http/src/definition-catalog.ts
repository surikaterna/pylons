import type { DefinitionCatalog, VerifiedContext } from "@pylons/contracts";
import { type ReadLanes, readMetadata } from "./transport.js";
import type { HttpSourceOptions } from "./types.js";

export function createHttpDefinitionCatalog(options: HttpSourceOptions, context: VerifiedContext): DefinitionCatalog {
  const lanes: ReadLanes = new Map();
  const bound = Object.freeze({ authorizationId: context.authorizationId });
  return {
    read(definition, cancellation) {
      try {
        const requested = Object.freeze({ pluginId: definition.pluginId, definitionVersion: definition.definitionVersion });
        return readMetadata(
          options,
          lanes,
          { kind: "definition", context: bound, definition: requested },
          cancellation,
          (plan) =>
            plan.definitions.find(
              (entry) => entry.identity.pluginId === requested.pluginId && entry.identity.definitionVersion === requested.definitionVersion,
            ),
          (code) => (code === "invalid-plan" ? "invalid-definition" : code),
        );
      } catch {
        return Promise.resolve({ success: false, error: { code: "invalid-definition" } });
      }
    },
  };
}
