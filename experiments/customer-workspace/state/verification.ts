import type { CustomerId, Details, startChooser } from "./selection.ts";

type Workspace = Pick<ReturnType<typeof startChooser>, "counts">;

export function check(condition: boolean, message: string) {
  if (!condition) throw Error(message);
}

export function barrier() {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  return {
    entered: entered.promise,
    release: release.resolve,
    hold() {
      entered.resolve();
      return release.promise;
    },
  };
}

export function clean(workspace: Workspace, expected: number) {
  const { readers, listeners, acquired, returned } = workspace.counts();
  check(readers === 0 && listeners === 0, "leaked observer");
  check(acquired === expected && returned === expected, "unbalanced acquisition");
}

export async function expectSelection(pull: ReturnType<Details["next"]>, id: CustomerId, revision: number) {
  const result = await pull;
  if (result.done) throw Error("unexpected completion");
  const value = result.value;
  check(Object.isFrozen(value) && Object.keys(value).length === 2, "expected frozen selection only");
  check(value.customerId === id && value.revision === revision, `unexpected selection ${JSON.stringify(value)}`);
  return value;
}
