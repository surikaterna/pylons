import type { Proposal, Rename } from "./contracts.ts";

export async function rename({ name }: Rename): Promise<Proposal> {
  return { proposedName: name.trim() };
}
