import type { ScopedGeneration } from "@pylons/contracts";
import { freeze, produce } from "immer";
import { handlers } from "../handlers.ts";
import { type Call, dispatch, initialState, type Receipt, type State, stateMetadata, stateSchema } from "../watchlist.generated.ts";

type Entry = { state: State; revision: number };

export function stateOwnerKey({ definition, scope }: ScopedGeneration, sessionId: string) {
  return JSON.stringify([definition.pluginId, stateMetadata.slot, scope.hostId, scope.tenantId, sessionId]);
}

export class WatchlistOwner {
  private readonly entries = new Map<string, Entry>();
  private readonly initial: Entry = { state: freeze(structuredClone(initialState), true), revision: 0 };

  apply(generation: ScopedGeneration, sessionId: string, call: Call): Receipt {
    const key = stateOwnerKey(generation, sessionId);
    const prior = this.entries.get(key) ?? this.initial;
    // Nothing yields between reading the owner, running the recipe and committing the replacement.
    const state = produce(prior.state, (draft) => dispatch(draft, call, handlers));
    const changed = state !== prior.state;
    const revision = prior.revision + Number(changed);
    if (changed) {
      stateSchema.parse(state);
      this.entries.set(key, { state, revision });
    }
    return { schemaVersion: stateMetadata.schemaVersion, state, revision, changed };
  }

  clear() {
    this.entries.clear();
  }
}
