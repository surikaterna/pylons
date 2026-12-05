import { expect, test } from "bun:test";
import { createHttpDefinitionCatalog, createHttpPlanSource } from "../src/index.js";
import type { HttpSourceOptions, MetadataGrant } from "../src/types.js";
import { Cancel, context, definition, options, plan, TestClock } from "./fixtures.js";

type Port = "plan" | "catalog";
type Effect = "control" | "expire" | "cancel" | "supersede";

const grant = { sourceId: "fixture", authorizedUntil: 1300, maxFreshnessMilliseconds: 300 };
const response = { success: true, data: { status: 200, body: JSON.stringify(plan()) } } as const;

async function checkFinalGetter(port: Port, initialGrant: MetadataGrant, effect: Effect) {
  const clock = new TestClock();
  let disposals = 0;
  let observations = 0;
  let permissions = 0;
  let later: Promise<{ readonly success: boolean }> | undefined;
  clock.schedule = () => ({
    dispose() {
      disposals++;
    },
  });
  const settings: HttpSourceOptions = {
    ...options("http://fixture.invalid", clock),
    authorization: {
      async authorize() {
        return { success: true, data: ++permissions === 1 ? initialGrant : grant };
      },
    },
    transport: {
      async read() {
        clock.time = Math.max(clock.time, 1199);
        return response;
      },
    },
  };
  const source = createHttpPlanSource(settings);
  const catalog = createHttpDefinitionCatalog(settings, context);
  const start = (caller: Cancel) => (port === "plan" ? source.read(context, caller) : catalog.read(definition, caller));
  const caller = new (class extends Cancel {
    override get cancelled() {
      // The first post-watchdog check precedes selection; stress the terminal getter.
      if (disposals === 1 && ++observations === 2) {
        if (effect !== "control") clock.time = 1200;
        if (effect === "supersede") later = start(new Cancel());
        if (effect === "cancel") this.cancel();
      }
      return super.cancelled;
    }
  })();
  const outcome = await start(caller);
  if (effect === "control") expect(outcome.success).toBe(true);
  else expect(outcome).toEqual({ success: false, error: { code: effect === "expire" ? "unavailable" : "cancelled" } });
  expect(observations).toBe(2);
  if (effect === "supersede") expect((await later)?.success).toBe(true);
  expect(caller.subscriptions).toBe(0);
  expect(disposals).toBe(effect === "supersede" ? 2 : 1);
}

for (const port of ["plan", "catalog"] as const) {
  for (const [limit, authorizedUntil, maxFreshnessMilliseconds] of [
    ["absolute", 1200, 500],
    ["start-relative", 1500, 200],
  ] as const) {
    test(`${port}: final cancellation getter precedes the ${limit} grant check`, async () => {
      for (const effect of ["control", "expire", "cancel", "supersede"] as const) {
        await checkFinalGetter(port, { ...grant, authorizedUntil, maxFreshnessMilliseconds }, effect);
      }
    });
  }
}
