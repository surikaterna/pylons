import { label } from "customer-label";
import { useState } from "react";

export function Card({ name }: { name: string }) {
  const [detail, setDetail] = useState("");
  async function show() {
    const { describe } = await import("./detail.js");
    setDetail(describe(name));
  }
  return (
    <button type="button" onClick={show}>
      {label(name)}
      {detail}
    </button>
  );
}
