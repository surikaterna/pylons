import assert from "node:assert/strict";

export function report(label: string, values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const quantile = (fraction: number) => {
    const value = sorted[Math.ceil(fraction * sorted.length) - 1];
    assert.notEqual(value, undefined);
    return value;
  };
  console.log(label, { n: values.length, min: sorted.at(0), median: quantile(0.5), p95: quantile(0.95), max: sorted.at(-1) });
}
