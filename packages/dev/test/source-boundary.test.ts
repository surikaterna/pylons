import { spyOn, test } from "bun:test";
import { strict as assert } from "node:assert";
import fs from "node:fs/promises";
import { join } from "node:path";
import { build } from "vite";
import { discover, snapshot } from "../src/plugins.js";
import { produce } from "../src/producer.js";
import { scratch } from "./harness.js";

test("the snapshot producer rejects an ordinary Vite asset before the asset read", async () => {
  await scratch(async (root) => {
    const directory = join(root, "b");
    const entry = join(directory, "src/factory.ts");
    const asset = join(directory, "src/label.txt");
    await Bun.write(asset, "Ordinary fixture label");
    await Bun.write(entry, 'export function factory() { return new URL("./label.txt", import.meta.url).href; }\n');
    const [plugin] = await discover(root, ["b"]);
    assert(plugin);
    const input = await snapshot(plugin);
    assert(!input.modules.has(asset));

    const readFile = spyOn(fs, "readFile");
    const assetReads = () => readFile.mock.calls.filter(([path]) => path === asset).length;
    try {
      await assert.rejects(produce(plugin, input), /import\.meta and Vite asset\/worker\/glob transforms are not supported/);
      assert.equal(assetReads(), 0);
      assert.equal(
        readFile.mock.calls.some(([path]) => path === entry),
        false,
        "entry comes from the snapshot",
      );
      // Positive control: this spy sees pinned stock Vite read the same in-package asset.
      await build({
        root: directory,
        configFile: false,
        envFile: false,
        publicDir: false,
        logLevel: "silent",
        esbuild: { tsconfigRaw: "{}" },
        build: { write: false, minify: false, lib: { entry, formats: ["es"] } },
      });
      assert.equal(assetReads(), 1);
    } finally {
      readFile.mockRestore();
    }
  });
});
