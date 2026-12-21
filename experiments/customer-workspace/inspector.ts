import assert from "node:assert/strict";
import type { Debugger } from "node:inspector";
import { Session } from "node:inspector/promises";
import { parentPort, workerData } from "node:worker_threads";

async function inspect(session: Session, target: unknown) {
  assert(parentPort && target && typeof target === "object");
  assert("url" in target && typeof target.url === "string" && "output" in target);
  assert("lineNumber" in target && typeof target.lineNumber === "number");
  assert("columnNumber" in target && typeof target.columnNumber === "number");
  const { url, lineNumber, columnNumber } = target;
  await session.post("Debugger.enable");
  const { locations, breakpointId } = await session.post("Debugger.setBreakpointByUrl", { url, lineNumber, columnNumber });
  const [location] = locations;
  assert(location && locations.length === 1);
  const script = await session.post("Debugger.getScriptSource", { scriptId: location.scriptId });
  assert.equal(script.scriptSource, target.output);

  const pauses = Promise.withResolvers<Debugger.PausedEventDataType>();
  const resumed = Promise.withResolvers<void>();
  let hits = 0;
  let resumes = 0;
  session.on("Debugger.paused", ({ params }) => {
    hits++;
    pauses.resolve(params);
  });
  session.on("Debugger.resumed", () => {
    resumes++;
    resumed.resolve();
  });
  parentPort.postMessage("bound");
  const { hitBreakpoints, callFrames } = await pauses.promise;
  assert.deepEqual(hitBreakpoints, [breakpointId]);
  const [frame] = callFrames;
  assert(frame);
  assert.deepEqual(frame.location, location);
  const { result, exceptionDetails } = await session.post("Debugger.evaluateOnCallFrame", {
    callFrameId: frame.callFrameId,
    expression: "({ input, request, version, trace })",
    returnByValue: true,
  });
  assert.equal(exceptionDetails, undefined);
  await session.post("Debugger.resume");
  await resumed.promise;
  assert.equal(hits, 1);
  assert.equal(resumes, 1);
  parentPort.postMessage({ ...location, values: result.value });
}

// A worker can resume the main isolate even while its event loop is paused.
const session = new Session();
session.connectToMainThread();
const timer = setTimeout(() => {
  session.disconnect();
  throw Error("inspector timeout");
}, 5000);
try {
  await inspect(session, workerData);
} finally {
  clearTimeout(timer);
  session.disconnect();
}
