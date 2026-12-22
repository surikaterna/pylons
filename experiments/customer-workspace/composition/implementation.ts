const contract = Symbol("implementation contract");

export type ImplementationRef<T> = {
  readonly id: `${string}.${string}`;
  readonly version: `${number}.${number}.${number}`;
  readonly [contract]: (value: T) => T;
};

export function implementationRef<T>(id: ImplementationRef<T>["id"], version: ImplementationRef<T>["version"]): ImplementationRef<T> {
  if (!/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(id)) throw new TypeError("Expected a namespaced implementation ID");
  if (!/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version)) throw new TypeError("Expected an exact release version");
  return Object.freeze({ id, version, [contract]: (value: T) => value });
}
