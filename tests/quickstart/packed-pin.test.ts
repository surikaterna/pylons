import { test } from "bun:test";
import assert from "node:assert/strict";
import { type EditorObservation, editorSha256, fixedPinResult, modes, states } from "./packed-pin.js";

const allStates = modes.flatMap((mode) => states.map((state): EditorObservation => ({ mode, state, sha256: editorSha256, bytes: 42 })));

test("requires every state's observation and an exact match to the unchanged pin", () => {
  assert.deepEqual(fixedPinResult(allStates), { status: "pass", expected: editorSha256, complete: true, observed: 12, mismatches: [] });
  assert.equal(fixedPinResult(allStates.slice(1)).status, "incomplete");
  assert.equal(fixedPinResult([...allStates.slice(1), ...allStates.slice(-1)]).status, "incomplete");
  assert.equal(fixedPinResult([...allStates, ...allStates.slice(-1)]).status, "incomplete");
});

test("reports mismatches from both modes without masking partial matrix execution", () => {
  const mismatches = allStates.filter(({ state }) => state === "title-staged").map((entry) => ({ ...entry, bytes: 43, sha256: "ab".repeat(32) }));
  const result = fixedPinResult([...allStates.filter(({ state }) => state !== "title-staged"), ...mismatches]);
  assert.equal(result.status, "fail");
  assert.equal(result.complete, true);
  assert.deepEqual(result.mismatches, mismatches);
  assert.deepEqual(fixedPinResult(mismatches), {
    status: "fail",
    expected: editorSha256,
    complete: false,
    observed: 2,
    mismatches,
  });
});
