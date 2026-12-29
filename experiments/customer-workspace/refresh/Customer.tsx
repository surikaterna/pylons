import { useState } from "react";
import { RetiredLookup, type start } from "./services";

type Props = Awaited<ReturnType<typeof start>>["screen"];

export function Customer({ title, initial, lookup, OrderEditor }: Props) {
  const [customer, setCustomer] = useState(initial);
  const [draft, setDraft] = useState("");
  const [count, setCount] = useState(0);
  async function next() {
    try {
      setCustomer(await lookup(customer.id === "1" ? "2" : "1"));
    } catch (error) {
      if (!(error instanceof RetiredLookup)) throw error;
    }
  }
  return (
    <>
      <h1>{title}</h1>
      <p>
        {customer.name} #{customer.id}
      </p>
      <button type="button" onClick={next}>
        Next customer
      </button>
      <button type="button" onClick={() => setCount(count + 1)}>
        Before: {count}
      </button>
      <OrderEditor orderId="draft" value={draft} onChange={setDraft} />
      <output>Draft: {draft}</output>
    </>
  );
}
