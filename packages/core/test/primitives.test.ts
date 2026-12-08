import { expect, test } from "bun:test";
import { capabilityKey, compatible } from "../src/compatibility.js";
import { analyzeDependencies, type DependencyBlock } from "../src/dependencyplan.js";
import { createEventEmitter } from "../src/eventemitter.js";

function node(id: string, required: readonly string[] = [], block?: DependencyBlock): [string, { required: readonly string[]; block?: DependencyBlock }] {
  return [id, block ? { required, block } : { required }];
}

function blocks(...entries: ReturnType<typeof node>[]) {
  const nodes = new Map(entries);
  analyzeDependencies(nodes);
  return [...nodes].map(([id, entry]) => [id, entry.block]);
}

test("emitter subscriptions, removal, fanout and terminal disposal", () => {
  const emitter = createEventEmitter<number>();
  const values: number[] = [];
  const first = emitter.event((value) => values.push(value));
  emitter.event(() => {
    throw new Error("private");
  });
  emitter.event((value) => values.push(value * 2));
  emitter.fire(1);
  first.dispose();
  emitter.fire(2);
  emitter.dispose();
  emitter.event((value) => values.push(value));
  emitter.fire(3);
  expect(values).toEqual([1, 2, 4]);
});

test("opaque versions are exact, not inferred ranges or normalized strings", () => {
  expect(compatible("^1.0.0", "1.2.0")).toBe(false);
  expect(compatible("revision", "revision")).toBe(true);
  expect(compatible("1", " 1")).toBe(false);
  expect(capabilityKey({ capabilityId: "x", contractVersion: "1:2" })).not.toBe(capabilityKey({ capabilityId: "x1", contractVersion: ":2" }));
});

test("self edges are cycles; missing edges block dependents without poisoning unrelated graphs", () => {
  expect(
    blocks(
      node("self", ["self"], "dependency-missing"),
      node("down", ["missing"]),
      node("missing", ["absent"]),
      node("unresolved", [], "dependency-missing"),
      node("ok"),
    ),
  ).toEqual([
    ["self", "dependency-cycle"],
    ["down", "dependency-missing"],
    ["missing", "dependency-missing"],
    ["unresolved", "dependency-missing"],
    ["ok", undefined],
  ]);
});

test("multiple cycles distinguish actual members from downstream nodes", () => {
  expect(blocks(node("a", ["b"]), node("b", ["a"]), node("c", ["c"]), node("d", ["b"]), node("p"), node("q", ["p"]))).toEqual([
    ["a", "dependency-cycle"],
    ["b", "dependency-cycle"],
    ["c", "dependency-cycle"],
    ["d", "dependency-missing"],
    ["p", undefined],
    ["q", undefined],
  ]);
});
