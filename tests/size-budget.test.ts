import { expect, test } from "bun:test";
import { assertPluginSize, assertStandaloneCoreBudget } from "../scripts/size-budget.js";

function compressed(gzip: number, brotli: number) {
  return { gzip: { bytes: gzip }, brotli: { bytes: brotli } };
}

const belowLimit = compressed(10_239, 10_239);

test("accepts 10,239 bytes for both encodings and both standalone Core profiles", () => {
  expect(() => assertStandaloneCoreBudget({ core: belowLimit, checkedCore: belowLimit })).not.toThrow();
});

for (const profile of ["core", "checkedCore"] as const) {
  for (const encoding of ["gzip", "brotli"] as const) {
    test.each([10_240, 10_241])(`${profile} rejects ${encoding} at %i bytes even when the other encoding fits`, (bytes) => {
      const bundles = { core: belowLimit, checkedCore: belowLimit, [profile]: { ...belowLimit, [encoding]: { bytes } } };
      expect(() => assertStandaloneCoreBudget(bundles)).toThrow(`${profile}:`);
    });
  }
}

test("the separate raw plugin cap permits exactly 16,384 bytes", () => {
  expect(() => assertPluginSize("title-case", 16_384)).not.toThrow();
  expect(() => assertPluginSize("title-case", 16_385)).toThrow("title-case");
});
