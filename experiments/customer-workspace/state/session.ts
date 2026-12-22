import { type Probe, startChooser } from "./selection.ts";

// Host inputs only. A new tenant admission gets a fresh incarnation, even for the same name.
export type Scope = Readonly<{
  tenant: string;
  incarnation: symbol;
  workspace: string;
  logicalOwner: string;
  schema: number;
}>;

type Transition = {
  stage?(): Promise<boolean>;
  retire?(): Promise<boolean>;
  probe?: Probe;
};

function compatible(a: Scope, b: Scope) {
  if (a.tenant !== b.tenant || a.incarnation !== b.incarnation) return false;
  return a.workspace === b.workspace && a.logicalOwner === b.logicalOwner && a.schema === b.schema;
}

type Active = { scope: Scope; generation: ReturnType<typeof startChooser> };

// One host slot per independently restartable chooser. Never look up a previous tenant by name.
export class CustomerSession {
  #active: Active | undefined;
  #busy = false;
  #closed = false;

  close() {
    this.#closed = true;
    const old = this.#active;
    this.#active = undefined;
    old?.generation.dispose();
  }

  #requireOpen() {
    if (this.#closed) throw Error("session closed");
  }

  async replace(scope: Scope, transition: Transition = {}) {
    this.#requireOpen();
    if (this.#busy) throw Error("replacement pending");
    this.#busy = true;
    let retiring = false;
    try {
      const { tenant, incarnation, workspace, logicalOwner, schema } = scope;
      const next = { tenant, incarnation, workspace, logicalOwner, schema };
      const { stage, retire, probe } = transition;
      if (stage && (await stage()) !== true) throw Error("staging failed");
      this.#requireOpen();
      const old = this.#active;
      retiring = true;
      this.#active = undefined;
      // Revoke the unique owner object before cleanup can reenter or retirement can suspend.
      const last = old?.generation.dispose();
      this.#requireOpen();
      if (old && retire && (await retire()) !== true) throw Error("retirement uncertain");
      this.#requireOpen();
      if (old) await old.generation.finishRetirement();
      this.#requireOpen();
      const generation = startChooser(probe, old && compatible(old.scope, next) ? last : undefined);
      this.#active = { scope: next, generation };
      const { chooser, details, counts } = generation;
      return { chooser, details, counts };
    } catch (error) {
      if (retiring) this.close();
      throw error;
    } finally {
      this.#busy = false;
    }
  }
}
