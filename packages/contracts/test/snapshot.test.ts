import { expect, test } from "bun:test";
import { snapshotJson } from "../src/index.js";
import { SnapshotFailure } from "../src/snapshot.js";

test("records capture sibling descriptors before descending into a reentrant child", () => {
  const sibling = { marker: "before" };
  const child = new Proxy(
    {},
    {
      ownKeys() {
        input.sibling = { marker: "replacement" };
        sibling.marker = "inside";
        return [];
      },
    },
  );
  const input = { child, sibling };
  expect(snapshotJson(input)).toEqual({ child: {}, sibling: { marker: "inside" } });
  expect(input.sibling.marker).toBe("replacement");
});

test("array proxies sample in key order and read length before descending", () => {
  const trace: string[] = [];
  const child = new Proxy(
    {},
    {
      ownKeys() {
        trace.push("child");
        target[1] = "changed by child";
        return [];
      },
    },
  );
  const target = [child, -0];
  const input = new Proxy(target, {
    ownKeys: () => ["0", "length", "1"],
    getOwnPropertyDescriptor(array, key) {
      trace.push(String(key));
      return Reflect.getOwnPropertyDescriptor(array, key);
    },
    get(array, key, receiver) {
      trace.push(`get ${String(key)}`);
      array[1] = "changed by get";
      return Reflect.get(array, key, receiver);
    },
  });
  expect(snapshotJson(input)).toEqual([{}, -0]);
  expect(trace).toEqual(["0", "length", "1", "get length", "child"]);
});

test("over-limit key lists fail without sampling descriptors", () => {
  const wide = Object.fromEntries(Array.from({ length: 10_001 }, (_, index) => [`k${index}`, null]));
  let descriptors = 0;
  const input = new Proxy(wide, {
    getOwnPropertyDescriptor(target, key) {
      descriptors++;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  expect(() => snapshotJson(input)).toThrow(SnapshotFailure);
  expect(descriptors).toBe(0);
  delete wide.k10000;
  expect(() => snapshotJson(input)).toThrow(SnapshotFailure);
  expect(descriptors).toBe(10_000);
  delete wide.k9999;
  expect(snapshotJson(input)).toEqual(wide);
  expect(descriptors).toBe(19_999);
});
