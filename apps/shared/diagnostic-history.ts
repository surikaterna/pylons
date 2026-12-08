// Each private diagnostic stream retains its own newest records in capture order.
export const diagnosticCapacity = 128;

export class DiagnosticHistory<T> {
  readonly #entries: T[] = [];
  #next = 0;

  push(entry: T): void {
    this.#entries[this.#next] = entry;
    this.#next = (this.#next + 1) % diagnosticCapacity;
  }

  snapshot(): T[] {
    return this.#entries.slice(this.#next).concat(this.#entries.slice(0, this.#next));
  }
}
