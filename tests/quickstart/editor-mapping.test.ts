import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { JsonValue } from "@pylons/contracts";
import type { ArtifactMapping } from "@pylons/loader-mf/browser";
import { classifyRelease } from "../../examples/host-plugin-quickstart/editor-host.js";
import { composeCatalog } from "../../examples/host-plugin-quickstart/operator-catalog.js";

const example = join(import.meta.dir, "../../examples/host-plugin-quickstart");
const origin = "http://127.0.0.1:8350";
const { mappings } = await composeCatalog(origin, {
  packages: await Promise.all(["title-tools", "slugify-title"].map((name) => Bun.file(join(example, "author", name, "package.json")).json())),
  operator: await Bun.file(join(example, "install/operator.json")).json(),
});
const mapping = mappings[0];
if (!mapping) throw new Error("Missing test mapping");

function withMetadata(mapping: ArtifactMapping, metadata: JsonValue): ArtifactMapping {
  return {
    ...mapping,
    definition: {
      ...mapping.definition,
      contributions: mapping.definition.contributions.map((entry) => ({ ...entry, metadata })),
    },
  };
}

describe("editor release compatibility", () => {
  test("Core ignores own object order, while MF retains the exact scalar and ordered array lookup", () => {
    const old = withMetadata(mapping, { list: [{ a: 0, b: null }, true, "0"] });
    expect(classifyRelease(old, withMetadata(mapping, { list: [{ b: null, a: 0 }, true, "0"] }))).toBe("unchanged");
    expect(classifyRelease(old, withMetadata(mapping, { list: [{ a: -0, b: null }, true, "0"] }))).toBe("incompatible");
    expect(classifyRelease(old, withMetadata(mapping, { list: [{ a: 0, b: null }, "0", true] }))).toBe("distinct");
    expect(classifyRelease(old, withMetadata(mapping, { list: [{ a: "0", b: null }, true, "0"] }))).toBe("distinct");
    expect(classifyRelease(old, withMetadata(mapping, { list: [{ a: 0, c: null }, true, "0"] }))).toBe("distinct");
  });

  test("a reusable executable cannot acquire different MF routing or publisher metadata", () => {
    for (const change of [
      { publisherId: "another_approved_author" },
      { host: "server" },
      { container: "another_container" },
      { expose: "./another-expose" },
      { exportName: "another_factory" },
      { executableFiles: [`${origin}/artifacts/another.js`] },
    ] satisfies readonly Partial<ArtifactMapping>[]) {
      expect(classifyRelease(mapping, { ...mapping, ...change })).toBe("incompatible");
    }
    expect(classifyRelease(mapping, { ...mapping, binding: { ...mapping.binding, locator: `${origin}/artifacts/another.js` } })).toBe("distinct");
  });
});
