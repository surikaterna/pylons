import assert from "node:assert/strict";

type CompressedSize = { gzip: { bytes: number }; brotli: { bytes: number } };

const pluginCap = 16_384;

export function assertPluginSize(name: string, bytes: number): void {
  assert(bytes <= pluginCap, `${name}: ${bytes} bytes exceeds the ${pluginCap}-byte plugin cap`);
}

export function assertStandaloneCoreBudget(bundles: Record<"core" | "checkedCore", CompressedSize>): void {
  for (const profile of ["core", "checkedCore"] as const) {
    const { gzip, brotli } = bundles[profile];
    assert(gzip.bytes < 10_240 && brotli.bytes < 10_240, `${profile}: gzip=${gzip.bytes}, brotli=${brotli.bytes}; each must be below 10,240 bytes (10 KiB)`);
  }
}
