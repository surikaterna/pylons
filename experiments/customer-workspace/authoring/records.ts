import type { Customer, Lookup } from "./contracts.ts";

export async function records({ id }: Lookup): Promise<Customer> {
  return { id, name: "Ada" };
}
