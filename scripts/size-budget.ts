import assert from "node:assert/strict";

type CompressedSize = { gzip: { bytes: number }; brotli: { bytes: number } };

const pluginCap = 16_384;
const coreBudget = {
  core: { gzip: 10_240, brotli: 10_240 },
  checkedCore: { gzip: 11_776, brotli: 10_752 },
};

export function assertPluginSize(name: string, bytes: number): void {
  assert(bytes <= pluginCap, `${name}: ${bytes} bytes exceeds the ${pluginCap}-byte plugin cap`);
}

export function assertStandaloneCoreBudget(bundles: Record<"core" | "checkedCore", CompressedSize>): void {
  for (const profile of ["core", "checkedCore"] as const) {
    for (const encoding of ["gzip", "brotli"] as const) {
      const { bytes } = bundles[profile][encoding];
      const limit = coreBudget[profile][encoding];
      assert(bytes < limit, `${profile}.${encoding}: ${bytes} bytes; required < ${limit} bytes`);
    }
  }
}
