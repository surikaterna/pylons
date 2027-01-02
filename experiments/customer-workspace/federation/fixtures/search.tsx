import { label } from "customer-label";
import { useState } from "react";

export function Search() {
  const [query, setQuery] = useState("");
  return <input aria-label={label(query)} value={query} onChange={(event) => setQuery(event.target.value)} />;
}
