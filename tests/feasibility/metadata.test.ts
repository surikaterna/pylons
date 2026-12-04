import { expect, test } from "bun:test";
import type { ArtifactLoader } from "@pylons/contracts";
import { activate } from "./activation.js";
import { isFactory } from "./factory-guard.js";
import { fixturePlan } from "./fixture-metadata.js";
import { admit, capability, executionDeadlineHeader } from "./metadata.js";
import { requestContext } from "./request-context.js";

const origin = "http://127.0.0.1:4000/";
const artifact = {
  target: "bun",
  expose: "./factory",
  file: "bun/remoteEntry.js",
  bytes: 1,
  sha256: "a".repeat(64),
} satisfies import("./artifact-index.js").Artifact;
function plan() {
  return fixturePlan(origin, artifact);
}
const now = 1000;
const deadline = String(now + 60_000);

function first<T>(values: readonly T[]): T {
  const value = values[0];
  if (value === undefined) throw new Error("fixture-absent");
  return value;
}

test("metadata admission narrows readonly contracts without executable imports", () => {
  const result = admit(JSON.stringify(plan()), "cli", origin, deadline, now);
  expect(Object.isFrozen(result.plan)).toBe(true);
  expect(result.request.extension.activation.kind).toBe("demand-capability");
});

test("disabled, wrong provenance, wrong wire version, legacy routing, mixed revision and target/origin fail closed", () => {
  const disabled = plan();
  first(disabled.inventory.installations).enabled = false;
  const unauthorized = plan();
  unauthorized.provenance.authorizationId = "wrong";
  const foreignSource = plan();
  foreignSource.provenance.sourceId = "wrong";
  const legacy = { ...plan(), scope: { hostId: "cli", tenantId: "opaque-a" } };
  const revision = plan();
  first(revision.configs).revision = "mixed";
  const validity = { freshUntil: 2000, authorizedUntil: 2000 };
  const v2 = { ...plan(), schemaVersion: 2, inventory: { ...plan().inventory, schemaVersion: 2, validity } };
  const v3WithDeadline = { ...plan(), inventory: { ...plan().inventory, validity } };
  const target = plan();
  first(first(target.inventory.installations).operatorBindings).locator = `${origin}browser/remoteEntry.js`;
  const foreign = plan();
  first(first(foreign.inventory.installations).operatorBindings).locator = "https://foreign.invalid/remoteEntry.js";
  for (const candidate of [disabled, unauthorized, foreignSource, legacy, revision, v2, v3WithDeadline, target, foreign]) {
    expect(() => admit(JSON.stringify(candidate), "cli", origin, deadline, now)).toThrow();
  }
});

test("private execution deadline must be present, finite, future, and within the host ceiling", () => {
  for (const invalid of [null, "", "Infinity", String(now), String(now - 1), String(now + 60_001)]) {
    expect(() => admit(JSON.stringify(plan()), "cli", origin, invalid, now)).toThrow("execution-grant-denied");
  }
});

const loader: ArtifactLoader = {
  async load() {
    return {
      success: true,
      data: {
        async activate({ providers }) {
          providers.register(capability, {
            async invoke() {
              return { success: true, data: null };
            },
          });
          return {
            success: true,
            data: {
              async cleanup() {
                return { success: true, data: undefined };
              },
            },
          };
        },
      },
    };
  },
};

test("activated private fixture stops accepting calls at its separately issued execution deadline", async () => {
  let time = now;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      return Response.json(fixturePlan(new URL(request.url).origin, artifact), { headers: { [executionDeadlineHeader]: deadline } });
    },
  });
  try {
    const session = await activate(server.url.href, "cli", loader, () => time);
    try {
      expect(await session.invoke(null, requestContext("valid"))).toEqual({ success: true, data: null });
      time = Number(deadline);
      await expect(session.invoke(null, requestContext("expired"))).rejects.toThrow("unavailable");
      expect(session.counts().invocations).toBe(1);
    } finally {
      await session.stop();
    }
  } finally {
    await server.stop(true);
  }
});

test("factory guard rejects invalid exports", () => {
  for (const candidate of [null, {}, { activate: 1 }, [], "factory"]) expect(isFactory(candidate)).toBe(false);
});
