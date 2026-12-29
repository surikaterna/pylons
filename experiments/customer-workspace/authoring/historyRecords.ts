import type { History, Lookup } from "./contracts.ts";

export async function historyRecords(_input: Lookup): Promise<History> {
  return [{ revision: 1, name: "Ada" }];
}
