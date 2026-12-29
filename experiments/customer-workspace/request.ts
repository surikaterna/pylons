export type Rename = { id: string; name: string; expectedRevision: number };
export type Ack = { revision: number };
export interface Customers {
  renameCustomer(input: Rename): Promise<Ack>;
}

export function readRename(value: unknown): Rename {
  if (!value || typeof value !== "object" || !("id" in value) || !("name" in value) || !("expectedRevision" in value)) throw Error("invalid payload");
  const { id, name, expectedRevision } = value;
  if (typeof id !== "string" || typeof name !== "string" || !name.trim()) throw Error("invalid customer");
  if (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw Error("invalid revision");
  return { id, name, expectedRevision };
}
