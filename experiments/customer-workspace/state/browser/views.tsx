import { useEffect, useState, useSyncExternalStore } from "react";
import type { Customer } from "../../authoring/contracts.ts";
import type { CustomerId, Details, Selection } from "../selection.ts";

export function projection(open: () => Details) {
  const listeners = new Set<() => void>();
  let reader: Details | undefined;
  let current: Selection | null = null;
  function publish(value: Selection | null) {
    current = value;
    for (const notify of listeners) notify();
  }
  async function pump(source: Details) {
    try {
      for await (const value of source) {
        if (reader !== source) return;
        if (!Object.isFrozen(value)) throw Error("mutable selection");
        publish(value);
      }
    } finally {
      if (reader === source) publish(null);
    }
  }
  function subscribe(notify: () => void) {
    listeners.add(notify);
    if (!reader) {
      reader = open();
      void pump(reader);
    }
    return () => {
      if (!listeners.delete(notify) || listeners.size) return;
      const old = reader;
      reader = undefined;
      current = null;
      void old?.return();
    };
  }
  const snapshot = () => current;
  return { subscribe, snapshot, size: () => listeners.size };
}

type Source = ReturnType<typeof projection>;
export type Lookup = (id: string) => Promise<Customer | undefined>;

export function Chooser({ source, select }: { source: Source; select(id: CustomerId): void }) {
  const current = useSyncExternalStore(source.subscribe, source.snapshot);
  const [filter, change] = useState("");
  const ids: CustomerId[] = [1, 2];
  return (
    <section aria-label="Customer chooser">
      <label>
        Filter customers
        <input value={filter} onChange={(event) => change(event.target.value)} />
      </label>
      {ids
        .filter((id) => String(id).includes(filter))
        .map((id) => (
          <button type="button" key={id} aria-pressed={current?.customerId === id} onClick={() => select(id)}>
            Customer {id}
          </button>
        ))}
    </section>
  );
}

function RecordView({ selection, lookup }: { selection: Selection; lookup: Lookup }) {
  const [customer, show] = useState<Customer>();
  useEffect(() => {
    let active = true;
    void lookup(String(selection.customerId)).then((result) => {
      if (active && result) show(result);
    });
    return () => {
      active = false;
    };
  }, [selection, lookup]);
  return <output>{customer ? `${customer.name} ${customer.id} revision ${selection.revision}` : "Loading"}</output>;
}

export function CustomerDetails({ source, lookup }: { source: Source; lookup: Lookup | undefined }) {
  const selection = useSyncExternalStore(source.subscribe, source.snapshot);
  return selection && lookup ? <RecordView key={selection.revision} selection={selection} lookup={lookup} /> : <output>Disconnected</output>;
}
