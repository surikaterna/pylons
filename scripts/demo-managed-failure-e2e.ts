import { startFixture } from "../apps/fixture-server/main.js";
import { balanced, check, count, get, list, snapshots } from "./demo-assert.js";
import { managedRaces } from "./demo-managed-race-e2e.js";
import { serverClient } from "./demo-server.js";

export async function unreachable(url: string): Promise<boolean> {
  try {
    await fetch(url);
    return false;
  } catch {
    return true;
  }
}

function assertDrained(report: unknown) {
  balanced(report);
  check(get(report, "timers") === 0 && get(report, "closing") === true && get(report, "security") === false, "managed-failure-runtime-drained");
  check(get(report, "rootsOwned") === get(report, "rootsCleaned"), "managed-failure-root-drained");
}

const faults: readonly (readonly [fault: string, diagnostic: string])[] = [
  ["metadata/server/a", "tenant a discovery"],
  ["metadata/server/b", "tenant b discovery"],
  ["catalog/server/a", "tenant a catalog"],
  ["catalog/server/b", "tenant b catalog"],
  ["security/a", "tenant a security startup"],
  ["security/b", "tenant b security startup"],
  ["command/b", "tenant b discovery"],
];

function assertFault(fault: string, messages: readonly unknown[], trace: readonly unknown[]) {
  if (fault.startsWith("metadata/") || fault.startsWith("catalog/")) {
    check(
      trace.some((entry) => get(entry, "path") === fault && get(entry, "status") === 503),
      "managed-observed-fixture-fault",
    );
  } else {
    const [stage, tenant] = fault.split("/");
    const command = messages.find((entry) => get(entry, "op") === (stage === "security" ? "security" : "discover") && get(entry, "tenant") === tenant);
    check(stage === "security" ? get(command, "success") === false : get(command, "status") === 503, "managed-observed-command-fault");
  }
}

async function startupFailure(fault: string, diagnostic: string) {
  const messages: unknown[] = [];
  const child = Bun.spawn([process.execPath, "--preload", "./scripts/demo-managed-fault-preload.ts", "scripts/demo-run.ts", "--smoke"], {
    env: { ...process.env, PYLONS_TEST_MANAGED_FAULT: fault },
    ipc: (message: unknown) => messages.push(message),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 5000,
  });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  check(!stdout.includes('"browser":') && !stdout.includes('"cliOrigin":'), `managed-false-ready:${fault}:${exit}`);
  check(exit === 2 && child.signalCode === null, `managed-startup-failure-exit:${fault}:${exit}`);
  check(stderr.trim() === `demo-startup-failed: ${diagnostic}`, `managed-safe-startup-diagnostic:${fault}`);
  const final: unknown = JSON.parse(stdout);
  check(get(get(final, "completion"), "exit") === 0 && !stdout.includes("SENTINEL"), "managed-failure-native-exit");
  const report = get(get(final, "stopped"), "report");
  assertDrained(report);
  check(count(report, "activation") === 0 && count(report, "evaluation") === 0, "managed-failed-startup-remains-lazy");
  const fixture = messages.map((message) => get(message, "fixture")).find((value) => typeof value === "string");
  const server = messages.map((message) => get(message, "server")).find((value) => typeof value === "string");
  check(fixture && server && (await unreachable(fixture)) && (await unreachable(server)), "managed-failure-transports-closed");
  const fixtureMessage = messages.find((message) => get(message, "fixture") === fixture);
  const trace = list(get(fixtureMessage, "trace"));
  assertFault(fault, messages, trace);
  check(!trace.some((entry) => String(get(entry, "path")).startsWith("artifacts/")), "managed-no-artifact-requests");
  console.log(`Managed startup rejects ${fault} and drains owned resources.`);
}

function assertFailedActivation(report: unknown) {
  check(
    snapshots(report, "a").some((entry) => entry.state === "failed"),
    "managed-init-failed-not-ready",
  );
  check(
    count(report, "activation", "basic-validation", "a") === 1 && count(report, "acquired", "basic-validation", "a") === 2,
    "managed-init-before-registration",
  );
  check(
    list(get(report, "events")).every((entry) => get(get(entry, "event"), "ready") !== true),
    "managed-init-never-publishes-provider",
  );
  check(count(report, "invocation") === 0 && count(report, "cleanup", "basic-validation", "a") === 2, "managed-init-rollback-before-shutdown");
}

async function initializationFailure() {
  const fixture = await startFixture();
  const path = "init/basic-validation/a";
  fixture.scopes.a.values["basic-validation"].initMode = "hold";
  fixture.fail(path);
  try {
    const server = await serverClient(fixture.origin, { kind: "bounded", timeoutMilliseconds: 5000 });
    try {
      const response = await fetch(new URL("validate", server.url), {
        method: "POST",
        headers: { authorization: "Bearer a-alice", "content-type": "application/json" },
        body: JSON.stringify({ title: "four" }),
      });
      check(
        fixture.trace.some((entry) => entry.path === path && entry.status === 503),
        "managed-real-init-http-failure",
      );
      check(response.status === 503, `managed-init-must-fail:${response.status}`);
      const report = await server.command({ op: "report" });
      assertFailedActivation(report);
      check(!`${await response.text()}${JSON.stringify(report)}`.includes("SENTINEL"), "managed-init-response-redacted");
    } finally {
      try {
        assertDrained(get(await server.command({ op: "shutdown" }), "report"));
      } finally {
        await server.close();
      }
    }
  } finally {
    await fixture.stop();
  }
  console.log("Compiled server rejects non-OK plugin initialization and rolls back acquired resources.");
}

function webValidate(url: string, token: string, claimed?: string) {
  const endpoint = new URL("validate", url);
  if (claimed) endpoint.searchParams.set("tenant", claimed);
  return fetch(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ title: "A long document title", reference: "REF-1" }),
    signal: AbortSignal.timeout(2000),
  });
}

async function standaloneControls() {
  const fixture = await startFixture();
  try {
    const server = await serverClient(fixture.origin, { kind: "bounded", timeoutMilliseconds: 5000 });
    try {
      const { url } = server;
      check((await webValidate(url, "invalid")).status === 401, "standalone-cold-unauthenticated");
      check((await webValidate(url, "a-alice", "b")).status === 403, "standalone-cold-cross-tenant");
      check(
        fixture.requests.every((path) => path === "operator/artifacts"),
        "standalone-auth-fails-before-discovery",
      );
      check((await webValidate(url, "a-alice")).status === 200, "standalone-cold-validation-needs-no-managed-boot");
      const artifactRequests = () => fixture.requests.filter((path) => path.startsWith("artifacts/")).length;
      const warmed = artifactRequests();
      check(warmed > 0, "standalone-cold-executable-observed");
      fixture.scopes.a.outage = true;
      fixture.scopes.b.outage = true;
      check((await webValidate(url, "a-alice")).status === 200, "standalone-admitted-warm-offline");
      check((await webValidate(url, "b-alice")).status === 503, "standalone-cold-offline-fails");
      check(artifactRequests() === warmed, "standalone-offline-does-not-fetch-executables");
    } finally {
      try {
        assertDrained(get(await server.command({ op: "shutdown" }), "report"));
      } finally {
        await server.close();
      }
    }
  } finally {
    await fixture.stop();
  }
  console.log("Compiled standalone Web retains cold authentication and validation, warm offline use, and cold offline failure.");
}

export async function managedFailures(only?: string) {
  for (const [fault, diagnostic] of faults) if (!only || only === fault) await startupFailure(fault, diagnostic);
  if (!only || only === "init") await initializationFailure();
  if (!only || only === "standalone") await standaloneControls();
  if (!only) await managedRaces();
}

if (import.meta.main) await managedFailures(process.argv[2]);
