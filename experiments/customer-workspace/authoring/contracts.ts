export type Lookup = { id: string };
export type Customer = { id: string; name: string };
export type History = readonly { revision: number; name: string }[];
export type Rename = Customer & { expectedRevision: number };
export type Proposal = { proposedName: string };
