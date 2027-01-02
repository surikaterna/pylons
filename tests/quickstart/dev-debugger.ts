import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SourceMap } from "node:module";
import type { CDPSession } from "playwright-core";

const original = "pylons-source:///@pylons-demo/title-case/author/title-case/convertTitle.ts";
type Location = { scriptId: string; lineNumber: number; columnNumber?: number | undefined };
type Parsed = { scriptId: string; url: string; sourceMapURL?: string | undefined };
type Pause = { hitBreakpoints?: string[] | undefined; callFrames: { callFrameId: string; location: Location }[] };
type Inspection = { digest: string; title: string; inspect: ((frameId: string) => Promise<void>) | undefined };

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((part: unknown) => typeof part === "string");
}

function originalMap(url: string | undefined, source: string) {
  const encoded = /^data:application\/json[^,]*;base64,([A-Za-z0-9+/=]+)$/.exec(url ?? "")?.[1];
  if (!encoded) return;
  const payload: unknown = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  assert(payload && typeof payload === "object" && "version" in payload && payload.version === 3);
  assert("sources" in payload && strings(payload.sources) && "sourcesContent" in payload && strings(payload.sourcesContent));
  assert("names" in payload && strings(payload.names) && "mappings" in payload && typeof payload.mappings === "string");
  if (payload.sourcesContent[payload.sources.indexOf(original)] !== source) return;
  return new SourceMap({
    version: 3,
    file: "handler.js",
    sourceRoot: "",
    sources: payload.sources,
    sourcesContent: payload.sourcesContent,
    names: payload.names,
    mappings: payload.mappings,
  });
}

function mapped(map: SourceMap, location: Location, line: number) {
  const entry = map.findEntry(location.lineNumber, location.columnNumber ?? 0);
  return "originalSource" in entry && entry.generatedLine === location.lineNumber && entry.originalSource === original && entry.originalLine === line
    ? entry
    : undefined;
}

async function bindOriginal(cdp: CDPSession, script: Parsed, map: SourceMap, line: number, digest: string) {
  const { scriptSource } = await cdp.send("Debugger.getScriptSource", { scriptId: script.scriptId });
  assert.equal(createHash("sha256").update(scriptSource).digest("hex"), digest);
  const { locations } = await cdp.send("Debugger.getPossibleBreakpoints", { start: { scriptId: script.scriptId, lineNumber: 0, columnNumber: 0 } });
  const location = locations.find((site) => mapped(map, site, line));
  assert(location, "No executable Chromium location for the requested original TS line");
  const binding = await cdp.send("Debugger.setBreakpoint", { location });
  assert(mapped(map, binding.actualLocation, line), "V8 moved the breakpoint off the requested original line");
  return binding;
}

export async function observeDebugger(cdp: CDPSession) {
  const scripts: Parsed[] = [];
  cdp.on("Debugger.scriptParsed", (event) => {
    if (event.url.startsWith("blob:")) scripts.push(event);
  });
  await cdp.send("Debugger.enable");
  return {
    parsed: () => scripts.length,
    async arm(source: string, target: string, digest: string, title: string, inspect?: (frameId: string) => Promise<void>) {
      const line = source.split("\n").findIndex((text) => text.trim() === target);
      assert(line >= 0);
      const selected = scripts.map((script) => ({ script, map: originalMap(script.sourceMapURL, source) })).find(({ map }) => map);
      assert(selected?.map, `Chromium did not report the edited inline TS map (Blob scripts: ${scripts.length})`);
      return observePause(cdp, selected.script, selected.map, line, { digest, title, inspect });
    },
  };
}

async function observePause(cdp: CDPSession, script: Parsed, map: SourceMap, line: number, { digest, title, inspect }: Inspection) {
  const binding = await bindOriginal(cdp, script, map, line, digest);
  const hit = Promise.withResolvers<unknown>();
  const onPause = async (pause: Pause) => {
    try {
      const [frame] = pause.callFrames;
      assert(frame && pause.hitBreakpoints?.includes(binding.breakpointId), "Expected actual breakpoint pause");
      assert.equal(frame.location.scriptId, binding.actualLocation.scriptId);
      const entry = mapped(map, frame.location, line);
      assert(entry, "Paused frame did not map back to the requested original TS line");
      const locals = await cdp.send("Debugger.evaluateOnCallFrame", {
        callFrameId: frame.callFrameId,
        expression: "[title, result]",
        returnByValue: true,
        throwOnSideEffect: true,
      });
      assert(!locals.exceptionDetails);
      assert.deepEqual(locals.result.value, [title, title.trim().toLowerCase()]);
      await inspect?.(frame.callFrameId);
      hit.resolve({
        original,
        line: entry.originalLine + 1,
        column: entry.originalColumn + 1,
        script: script.url,
        generated: frame.location,
        digest,
        breakpointId: binding.breakpointId,
        locals: locals.result.value,
      });
    } catch (error) {
      hit.reject(error);
    } finally {
      await cdp.send("Debugger.resume").catch(hit.reject);
    }
  };
  cdp.once("Debugger.paused", onPause);
  return {
    proof: hit.promise,
    async close() {
      cdp.off("Debugger.paused", onPause);
      await cdp.send("Debugger.removeBreakpoint", { breakpointId: binding.breakpointId });
    },
  };
}
