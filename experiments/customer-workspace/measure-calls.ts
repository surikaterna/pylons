import assert from "node:assert/strict";
import { open as candidate } from "./candidate.ts";
import { open as direct } from "./direct.ts";
import { report } from "./samples.ts";

function series(open: typeof direct) {
  const first: number[] = [];
  const steady: number[] = [];
  return { open, first, steady };
}

async function trial(samples: ReturnType<typeof series>) {
  const { host, api } = await samples.open();
  try {
    assert.deepEqual(host.snapshot(), { id: "one", name: "Original", revision: 0 });
    const warmup = 100;
    for (let expectedRevision = 0; expectedRevision <= warmup + 500; expectedRevision++) {
      const name = expectedRevision % 2 ? "Ada" : "Bea";
      const request = { id: "one", name: ` ${name} `, expectedRevision };
      const start = performance.now();
      const ack = await api.renameCustomer(request);
      const us = (performance.now() - start) * 1000;
      if (!expectedRevision) samples.first.push(us);
      if (expectedRevision > warmup) samples.steady.push(us);
      const revision = expectedRevision + 1;
      assert.deepEqual(ack, { revision });
      assert.deepEqual(host.snapshot(), { id: "one", name, revision });
      assert.equal(host.trace.at(-1), `invoke A: ${name}`);
    }
    assert.equal(host.trace.length, warmup + 502);
    const before = host.snapshot();
    const input = { id: "one", name: "Denied", expectedRevision: before.revision };
    host.allowed = false;
    await assert.rejects(api.renameCustomer(input), /guard: (denied|unavailable)/);
    host.caller.abort();
    await assert.rejects(api.renameCustomer(input), /disposed/);
    assert.deepEqual(host.snapshot(), before);
  } finally {
    await host.close();
  }
  assert.equal(host.trace.at(-1), "stop A");
}

const control = series(direct);
const proxy = series(candidate);
for (let i = 0; i < 20; i++) {
  for (const samples of i % 2 ? [proxy, control] : [control, proxy]) await trial(samples);
}
for (const [label, samples] of Object.entries({ control, proxy })) {
  report(`${label} first us`, samples.first);
  report(`${label} steady us`, samples.steady);
}
