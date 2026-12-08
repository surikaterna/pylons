import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFixture } from "../../apps/fixture-server/main.js";
import { diagnosticCapacity } from "../../apps/shared/diagnostic-history.js";
import { diagnosticView } from "../../apps/shared/diagnostic-view.js";
import { DemoHost } from "../../apps/shared/host.js";
import { bindLogging, diagnostics, loggingPrivacyProbe } from "../../apps/shared/logging.js";
import { remoteEvent } from "../../apps/shared/trace-contract.js";

const loops = diagnosticCapacity * 4;
const planPath = "metadata/cli/a";
const heldPath = "init/basic-validation/a";
type Fixture = Awaited<ReturnType<typeof startFixture>>;

async function fixtureForProbe(output: string): Promise<Fixture> {
  // Only metadata is served from these mappings; the probe runs the real factory directly.
  await Bun.write(
    join(output, "artifacts.json"),
    JSON.stringify(
      ["basic-validation", "reference-required"].flatMap((plugin) =>
        ["browser", "server"].map((target) => ({ plugin, target, file: `artifacts/${plugin}/${target}.js`, bytes: 100, sha256: "a".repeat(64) })),
      ),
    ),
  );
  return startFixture(0, 60000, output);
}

async function heldRequest(fixture: Fixture): Promise<{ held: Promise<Response> }> {
  fixture.hold(heldPath);
  fixture.fail(heldPath);
  const held = fetch(new URL(`${heldPath}?ignored=SECRET_QUERY_SENTINEL`, fixture.origin), { headers: { authorization: "SECRET_HEADER_SENTINEL" } });
  // If an earlier assertion fails, stopping the fixture may reject the outstanding read.
  void held.catch(() => {});
  // Observe issuance without awaiting the held response.
  for (let attempt = 0; attempt < 100 && !fixture.requests.includes(heldPath); attempt++) await Bun.sleep(5);
  expect(fixture.requests).toEqual([heldPath]);
  expect(fixture.trace).toEqual([]);
  return { held };
}

async function exercise(host: DemoHost, fixture: Fixture) {
  host.initializeSecurity(true);
  for (let index = 0; index < loops; index++) {
    fixture.scopes.a.revision = `r${index + 2}`;
    fixture.scopes.a.enabled = index % 2 !== 0;
    expect((await host.refresh("a")).response().result.success).toBe(true);
    if (fixture.scopes.a.enabled) expect(await host.validate("a-alice", { title: "SECRET_DOCUMENT_SENTINEL" })).toEqual({ code: 0 });
  }
}

function reentrantRemote(host: DemoHost): void {
  const now = host.clock.now.bind(host.clock);
  host.clock.now = () => {
    host.clock.now = now;
    remoteEvent("replacement", "basic-validation", undefined, { resource: "inner" });
    return now();
  };
  remoteEvent("replacement", "basic-validation", undefined, { resource: "outer" });
}

function checkWindows(report: ReturnType<DemoHost["report"]>, fixture: Fixture) {
  const counts = {
    lifecycle: report.events.length,
    source: report.sourceOutcomes.length,
    remote: report.remote.length,
    middleware: report.logging.middleware.length,
    backend: report.logging.backend.length,
    requests: fixture.requests.length,
    responses: fixture.trace.length,
  };
  for (const size of Object.values(counts)) expect(size).toBe(diagnosticCapacity);
  expect(report.sourceOutcomes.map(({ operationId }) => operationId)).toEqual(
    Array.from({ length: diagnosticCapacity }, (_, index) => `source-${loops - diagnosticCapacity + index + 1}`),
  );
  const lastOrder = report.remote.at(-1)?.order ?? -1;
  expect(lastOrder).toBeGreaterThan(loops);
  expect(report.remote.map(({ order }) => order)).toEqual(Array.from({ length: diagnosticCapacity }, (_, index) => lastOrder - diagnosticCapacity + index + 1));
  const calls = report.remote.filter(({ kind }) => kind === "invocation");
  expect(calls.length).toBeGreaterThan(1);
  expect(calls.every(({ minimalContext, traceId }) => minimalContext === true && typeof traceId === "string")).toBe(true);
  expect(new Set(calls.map(({ traceId }) => traceId)).size).toBe(calls.length);
  expect(fixture.requests.every((path) => path === planPath)).toBe(true);
  expect(fixture.trace.every(({ path, status }) => path === planPath && status === 200)).toBe(true);
  return counts;
}

async function verifyTail(host: DemoHost, fixture: Fixture, held: Promise<Response>) {
  const report = host.report();
  const view = diagnosticView(host);
  const requests = fixture.requests;
  const trace = fixture.trace;
  const counts = checkWindows(report, fixture);
  const detached = JSON.stringify({ report, view, requests, trace });
  expect(view.events).toHaveLength(diagnosticCapacity);
  expect(view.sources.map(({ operationId }) => operationId)).toEqual(report.sourceOutcomes.map(({ operationId }) => operationId));
  expect(view.events.map(({ at }) => at)).toEqual(report.events.map(({ at }) => at));

  fixture.fail(planPath);
  expect((await host.refresh("a")).response().result).toEqual({ success: false, error: { code: "unavailable" } });
  expect(diagnosticView(host).sources.at(-1)).toMatchObject({ operationId: `source-${loops + 1}`, code: "unavailable" });
  fixture.release(heldPath);
  const response = await held;
  expect(response.status).toBe(503);
  const bytes = await response.arrayBuffer();
  expect(fixture.trace.at(-1)).toMatchObject({
    path: heldPath,
    status: 503,
    bytes: bytes.byteLength,
    sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
  });
  expect(fixture.requests.includes(heldPath)).toBe(false);
  reentrantRemote(host);
  diagnostics.write({ level: "warn", code: "plan-invalid", correlation: "c777" });
  loggingPrivacyProbe();
  const next = host.report();
  expect(next.remote.slice(-2).map(({ order, resource }) => [order, resource])).toEqual([
    [(report.remote.at(-1)?.order ?? -1) + 1, "inner"],
    [(report.remote.at(-1)?.order ?? -1) + 2, "outer"],
  ]);
  for (const lines of [next.logging.middleware, next.logging.backend]) {
    expect(lines).toHaveLength(diagnosticCapacity);
    expect(lines.at(-2)).toContain("plan-invalid c777");
    expect(lines.at(-1)).toContain("plan-invalid c0");
  }
  const stopped = await host.shutdown();
  expect(stopped.report.events.at(-1)?.event).toMatchObject({ kind: "state-changed", snapshot: { state: "stopped" } });
  expect(stopped.report).toMatchObject({ timers: 0, rootsOwned: 1, rootsCleaned: 1 });
  expect(JSON.stringify({ report, view, requests, trace })).toBe(detached);
  expect(detached + JSON.stringify({ next, stopped, trace: fixture.trace })).not.toContain("SENTINEL");
  console.log("Diagnostic retention receipt", JSON.stringify({ loops, counts, remoteOrder: next.remote.at(-1)?.order, releasedStatus: response.status }));
}

test("private diagnostic windows retain the latest records after wraparound", async () => {
  loggingPrivacyProbe();
  bindLogging();
  const output = await mkdtemp(join(tmpdir(), "pylons-retention-"));
  try {
    const fixture = await fixtureForProbe(output);
    const host = new DemoHost(
      "cli",
      fixture.origin,
      {
        async load() {
          return { success: true, data: (await import("../../plugins/basic-validation/src/factory.js")).factory };
        },
      },
      fixture.artifacts,
    );
    try {
      host.own(host.onDiagnostics(() => {}).dispose);
      const { held } = await heldRequest(fixture);
      await exercise(host, fixture);
      await verifyTail(host, fixture, held);
    } finally {
      await host.shutdown();
      await fixture.stop();
    }
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}, 15000);
