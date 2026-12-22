import type { ImplementationRef } from "./implementation.ts";

export type View<Props> = (props: Props) => unknown;

export type ViewRef<Props> = {
  readonly implementation: ImplementationRef<View<Props>>;
  readonly parse: (input: unknown) => Props | undefined;
};
