import { expect, test } from "bun:test";
import { requestContext } from "./request-context.js";
import { bounded, FeasibilityTimeout } from "./timeout.js";

test("private boundary timeouts are bounded and successful work clears the timer", async () => {
  expect(await bounded(Promise.resolve("completed"), 100)).toBe("completed");
  await expect(bounded(new Promise<never>(() => {}), 1)).rejects.toBeInstanceOf(FeasibilityTimeout);
});

test("feasibility invokes with minimal, request-local context", () => {
  const first = requestContext();
  const second = requestContext();
  expect(first).not.toBe(second);
  expect(first.cancellation.cancelled).toBe(false);
  expect(Object.keys(first)).toEqual(["cancellation"]);
});
