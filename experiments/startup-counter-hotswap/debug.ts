import assert from "node:assert/strict";
import { SourceMap } from "node:module";
import { pathToFileURL } from "node:url";
import { record } from "./protocol.ts";

type Message = Record<string, unknown>;

async function open(endpoint: string) {
  const socket = new WebSocket(endpoint);
  try {
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("inspector unavailable")), { once: true });
      AbortSignal.timeout(3000).addEventListener("abort", () => reject(new Error("inspector connection timeout")), { once: true });
    });
    return socket;
  } catch (error) {
    socket.close();
    throw error;
  }
}

function receive(socket: WebSocket, match: (message: Message) => boolean) {
  return new Promise<Message>((resolve, reject) => {
    const lifetime = new AbortController();
    const deadline = AbortSignal.timeout(3000);
    const options = { signal: lifetime.signal };
    const fail = () => {
      lifetime.abort();
      reject(new Error("inspector disconnected or response timed out"));
    };
    socket.addEventListener("close", fail, options);
    deadline.addEventListener("abort", fail, options);
    socket.addEventListener(
      "message",
      ({ data }) => {
        const body: unknown = typeof data === "string" ? JSON.parse(data) : null;
        if (!record(body) || !match(body)) return;
        lifetime.abort();
        resolve(body);
      },
      options,
    );
  });
}

export async function connect(endpoint: string) {
  const socket = await open(endpoint);
  let serial = 0;
  return {
    close: () => socket.close(),
    paused: () => receive(socket, ({ method }) => method === "Debugger.paused"),
    async send(method: string, params: Message = {}) {
      const id = ++serial;
      const pending = receive(socket, (response) => response.id === id);
      socket.send(JSON.stringify({ id, method, params }));
      const message = await pending;
      assert(record(message.result), `${method}: ${JSON.stringify(message.error)}`);
      return message.result;
    },
  };
}

export function originalBreakpoint(js: string, sourcePath: string, edited: string) {
  const encoded = js.split("sourceMappingURL=data:application/json;base64,").at(-1)?.trim();
  assert(encoded);
  const payload: unknown = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  assert(record(payload) && typeof payload.mappings === "string");
  const source = pathToFileURL(sourcePath).href;
  assert.deepEqual(payload.sources, [source]);
  assert.deepEqual(payload.sourcesContent, [edited]);
  const map = new SourceMap({ version: 3, sources: [source], mappings: payload.mappings, names: [], file: "", sourceRoot: "", sourcesContent: [edited] });
  const lines = edited.split("\n");
  const line = lines.findIndex((text) => text.includes("EDIT_HERE"));
  const statement = lines[line] ?? "";
  const column = statement.indexOf("const next");
  const end = statement.indexOf(";", column);
  assert(line >= 0 && column >= 0 && end > column);
  return { map, line, column, end, source, generated: findGenerated(js, map, line, column) };
}

function findGenerated(js: string, map: SourceMap, line: number, column: number) {
  for (const [lineNumber, text] of js.split("\n").entries()) {
    const columnNumber = text.search(/\S/);
    if (columnNumber < 0) continue;
    const entry = map.findEntry(lineNumber, columnNumber);
    if ("originalLine" in entry && entry.originalLine === line && entry.originalColumn === column) return { lineNumber, columnNumber };
  }
  throw new Error("no mapped statement in edited source");
}

export async function bind(debug: Awaited<ReturnType<typeof connect>>, js: string, url: string, point: ReturnType<typeof originalBreakpoint>) {
  await debug.send("Debugger.enable");
  const bound = await debug.send("Debugger.setBreakpointByUrl", { url, ...point.generated });
  assert(typeof bound.breakpointId === "string" && Array.isArray(bound.locations) && bound.locations.length === 1);
  const location: unknown = bound.locations[0];
  assert(record(location) && typeof location.scriptId === "string");
  const script = await debug.send("Debugger.getScriptSource", { scriptId: location.scriptId });
  assert.equal(script.scriptSource, js);
  return { id: bound.breakpointId, scriptId: location.scriptId };
}

export async function inspectCount(
  debug: Awaited<ReturnType<typeof connect>>,
  pause: Message,
  breakpoint: Awaited<ReturnType<typeof bind>>,
  point: ReturnType<typeof originalBreakpoint>,
) {
  assert(record(pause.params) && Array.isArray(pause.params.callFrames));
  assert.deepEqual(pause.params.hitBreakpoints, [breakpoint.id]);
  const frame: unknown = pause.params.callFrames[0];
  assert(record(frame) && typeof frame.callFrameId === "string" && record(frame.location));
  const { scriptId, lineNumber, columnNumber } = frame.location;
  assert.equal(scriptId, breakpoint.scriptId);
  assert(typeof lineNumber === "number" && typeof columnNumber === "number");
  const mapped = point.map.findEntry(lineNumber, columnNumber);
  assert("originalSource" in mapped);
  assert.equal(mapped.originalSource, point.source);
  assert.equal(mapped.originalLine, point.line);
  // V8 snaps the declaration breakpoint forward to its first executable position.
  assert(mapped.originalColumn >= point.column && mapped.originalColumn <= point.end);
  const evaluated = await debug.send("Debugger.evaluateOnCallFrame", { callFrameId: frame.callFrameId, expression: "count", returnByValue: true });
  assert(record(evaluated.result));
  return { count: evaluated.result.value, column: mapped.originalColumn };
}
