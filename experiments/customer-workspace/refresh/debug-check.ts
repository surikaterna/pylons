import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { generatedPositionFor, originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import type { CDPSession, Page } from "playwright-core";
import { editable, type Watcher } from "./watch";

type Script = { scriptId: string; url: string; sourceMapURL?: string };
type Location = { scriptId: string; lineNumber: number; columnNumber?: number };
type Frame = { callFrameId: string; functionName: string; location: Location };
type Pause = { hitBreakpoints?: string[]; callFrames: Frame[] };

function mapped(script: Script, source: string, generated: string) {
  const data = /^data:application\/json;base64,(\S+)$/.exec(script.sourceMapURL ?? "")?.[1];
  assert(data);
  const map = new TraceMap(Buffer.from(data, "base64").toString());
  assert.deepEqual(map.sources, ["records.ts"]);
  assert.deepEqual(map.sourcesContent, [source]);
  const lines = source.split("\n");
  const index = lines.findIndex((line) => line.includes('return { id, name: "Grace" };'));
  const column = lines[index]?.indexOf("return");
  assert(column !== undefined && column >= 0);
  const original = { source: "records.ts", line: index + 1, column };
  const position = generatedPositionFor(map, original);
  assert(position.line !== null && position.column !== null);
  // esbuild maps the indentation too; Chromium binds at the first executable token.
  const lineNumber = position.line - 1;
  const token = generated
    .split("\n")
    [lineNumber]?.slice(position.column)
    .match(/^\s*return\b/);
  assert(token);
  const location = { scriptId: script.scriptId, lineNumber, columnNumber: position.column + token[0].indexOf("return") };
  function verify(actual: Location) {
    assert.deepEqual(actual, location);
    const reverse = originalPositionFor(map, { line: actual.lineNumber + 1, column: actual.columnNumber });
    assert.deepEqual(reverse, { ...original, name: null });
  }
  verify(location);
  return { location, original, verify };
}

async function bind(cdp: CDPSession, scripts: Script[], url: string, digest: string, source: string, old: string) {
  const expected = `${url}records/${digest}.js`;
  const matches = scripts.filter((script) => script.url === expected || script.url === `${expected}?import`);
  assert.equal(matches.length, 1, expected);
  const [script] = matches;
  assert(script);
  const { scriptSource } = await cdp.send("Debugger.getScriptSource", { scriptId: script.scriptId });
  assert.equal(createHash("sha256").update(scriptSource).digest("hex"), digest);
  assert.throws(() => mapped(script, old, scriptSource));
  const target = mapped(script, source, scriptSource);
  assert.throws(() => target.verify({ ...target.location, lineNumber: target.location.lineNumber + 1 }));
  const result = await cdp.send("Debugger.setBreakpoint", { location: target.location });
  target.verify(result.actualLocation);
  console.log("Bound", script.url, target.original, result.actualLocation);
  return { ...target, breakpointId: result.breakpointId };
}

async function inspect(cdp: CDPSession, pause: Pause, target: Awaited<ReturnType<typeof bind>>, digest: string) {
  try {
    assert.deepEqual(pause.hitBreakpoints, [target.breakpointId]);
    const [frame] = pause.callFrames;
    assert(frame && frame.functionName === "records");
    target.verify(frame.location);
    const { result, exceptionDetails } = await cdp.send("Debugger.evaluateOnCallFrame", {
      callFrameId: frame.callFrameId,
      expression: "[id, customerFixture.services.records.digest(), document.querySelector('p').textContent]",
      returnByValue: true,
    });
    assert.equal(exceptionDetails, undefined);
    assert.deepEqual(result.value, ["2", digest, "Ada #1"]);
    console.log("Paused", frame.functionName, frame.location, result.value);
  } finally {
    await cdp.send("Debugger.resume");
  }
}

async function click(page: Page, cdp: CDPSession, target: Awaited<ReturnType<typeof bind>>, digest: string) {
  const first = Promise.withResolvers<Pause>();
  let hits = 0;
  cdp.on("Debugger.paused", (pause) => {
    hits++;
    first.resolve(pause);
  });
  const timer = setTimeout(() => first.reject(Error("Missing records breakpoint")), 4000);
  try {
    await Promise.all([first.promise.then((pause) => inspect(cdp, pause, target, digest)), page.getByRole("button", { name: "Next customer" }).click()]);
    await page.getByText("Grace #2", { exact: true }).waitFor();
    assert.equal(hits, 1);
    await cdp.send("Debugger.removeBreakpoint", { breakpointId: target.breakpointId });
  } finally {
    clearTimeout(timer);
  }
}

async function observe(page: Page) {
  await page.getByText("Ada #1").waitFor();
  await page.getByRole("textbox", { name: "Order draft" }).fill("rush");
  return page.evaluateHandle(() => {
    const { services, root } = customerFixture;
    const results: string[] = [];
    const observer = new MutationObserver(() => results.push(document.querySelector("p")?.textContent ?? ""));
    observer.observe(document.querySelector("main") ?? document, { subtree: true, childList: true, characterData: true });
    return {
      document,
      services,
      root,
      lease: services.editor.lease(),
      field: document.querySelector("input"),
      results,
      observer,
      offset: services.trace.length,
    };
  });
}

async function preserved(before: Awaited<ReturnType<typeof observe>>, digest: string) {
  const state = await before.evaluate((old) => {
    old.observer.disconnect();
    const { root, services } = customerFixture;
    const same = old.document === document && old.root === root && old.services === services && old.field === document.querySelector("input");
    const active = services.editor.lease() === old.lease && old.lease?.active();
    return { same, active, draft: old.field?.value, digest: services.records.digest(), trace: services.trace.slice(old.offset), results: old.results };
  });
  assert.deepEqual(state, {
    same: true,
    active: true,
    draft: "rush",
    digest,
    trace: ["load customers.records", "start customers.records", "stop customers.records", "invoke customers.records"],
    results: ["Grace #2"],
  });
}

export async function debugCheck(page: Page, records: Watcher) {
  const before = await observe(page);
  const cdp = await page.context().newCDPSession(page);
  try {
    const scripts: Script[] = [];
    cdp.on("Debugger.scriptParsed", (script) => scripts.push(script));
    await cdp.send("Debugger.enable");
    const a = records.latest();
    const old = readFileSync(editable, "utf8");
    const source = old.replace("Ada", "Grace").replace("  return", "\n  return");
    writeFileSync(editable, source);
    await page.waitForFunction((a) => {
      const current = customerFixture.services.records.digest();
      return current && current !== a;
    }, a);
    const b = records.latest();
    assert.notEqual(a, b);
    assert.equal(records.publications(), 2);
    const target = await bind(cdp, scripts, page.url(), b, source, old);
    await click(page, cdp, target, b);
    await preserved(before, b);
    await page.evaluate(() => customerFixture.close());
  } finally {
    await cdp.detach();
    await before.dispose();
  }
}
