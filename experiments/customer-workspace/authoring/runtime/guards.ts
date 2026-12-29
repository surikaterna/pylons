import type { Customer, History, Lookup, Proposal, Rename } from "../contracts.ts";

export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function revision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function lookup(value: unknown): value is Lookup {
  return object(value) && text(value.id);
}

function customer(value: unknown): value is Customer {
  return object(value) && text(value.name) && lookup(value);
}

// Host-owned payload contracts, not implementation paths or activation policy.
export const guards = {
  "customers.records": { input: lookup, output: customer },
  "customers.historyRecords": {
    input: lookup,
    output: (value: unknown): value is History =>
      Array.isArray(value) && value.every((row: unknown) => object(row) && revision(row.revision) && text(row.name)),
  },
  "customers.warmup": {
    input: (value: unknown): value is null => value === null,
    output: (value: unknown): value is { ready: boolean } => object(value) && typeof value.ready === "boolean",
  },
  "customers.rename": {
    input: (value: unknown): value is Rename => object(value) && revision(value.expectedRevision) && customer(value),
    output: (value: unknown): value is Proposal => object(value) && text(value.proposedName),
  },
};

export function contract(id: string) {
  return Object.entries(guards).find(([key]) => key === id)?.[1];
}
