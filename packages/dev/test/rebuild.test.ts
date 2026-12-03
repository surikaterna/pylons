import { test } from "bun:test";
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { discover, snapshot } from "../src/plugins.js";
import { produce } from "../src/producer.js";
import { update, type Watched } from "../src/rebuild.js";
import { Session } from "../src/session.js";
import { scratch } from "./harness.js";

async function setup(root: string) {
  const states: Watched[] = [];
  const initial = [];
  for (const plugin of await discover(root, ["**/*"])) {
    const input = await snapshot(plugin);
    initial.push({ metadata: plugin.metadata, source: await produce(plugin, input) });
    states.push({ plugin, stamp: input.stamp, error: undefined });
  }
  const [a, b, c] = states;
  assert(a && b && c);
  return { a, b, c, session: new Session(initial) };
}

test("a superseded B build does not lose the final X save or retry stable syntax errors", async () => {
  await scratch(async (root) => {
    const { a, b, c, session } = await setup(root);
    const before = session.catalog();
    const file = join(root, "b/src/format.ts");
    const x = (await Bun.file(file).text()).replace("b:first", "b:stable-x");
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    await Bun.write(file, x);
    const pending = update(b, async (plugin, input) => {
      entered.resolve();
      await resume.promise;
      return produce(plugin, input);
    });
    await Promise.race([entered.promise, pending]);
    try {
      await Bun.write(file, x.replace("b:stable-x", "b:transient-y"));
    } finally {
      resume.resolve();
    }
    const superseded = await pending;
    assert(superseded && superseded.source === null);
    session.report(superseded.name, superseded.source);
    assert.equal(session.catalog().cursor, 0);

    await Bun.write(file, x);
    const restored = await update(b);
    assert(restored?.source);
    assert.match(restored.source, /b:stable-x:/);
    session.report(restored.name, restored.source);
    const after = session.catalog();
    assert.equal(after.cursor, 1);
    assert.equal(after.plugins[1]?.attempts, 3);
    assert.deepEqual(await Promise.all([update(a), update(c)]), [undefined, undefined]);
    assert.deepEqual([after.plugins[0], after.plugins[2]], [before.plugins[0], before.plugins[2]]);

    await Bun.write(file, "export function format( {\n");
    assert.deepEqual(await update(b), { name: restored.name, source: null });
    assert.equal(await update(b), undefined);
  });
});
