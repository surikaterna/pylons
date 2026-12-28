import assert from "node:assert/strict";
import { SourceMap } from "node:module";
import { resolve } from "node:path";

function record(value: unknown): asserts value is Record<string, unknown> {
  assert(value && typeof value === "object" && !Array.isArray(value));
}

function transport(socket: WebSocket) {
  const reader = new ReadableStream<string>({
    start(controller) {
      socket.onmessage = ({ data }) => controller.enqueue(data);
      socket.onclose = () => controller.close();
      socket.onerror = () => controller.error(Error("inspector disconnected"));
    },
  }).getReader();
  return async () => {
    const { value } = await reader.read();
    assert(value, "unexpected inspector EOF");
    const message: unknown = JSON.parse(value);
    record(message);
    return message;
  };
}

function debuggerSession(socket: WebSocket) {
  const next = transport(socket);
  const scripts = new Map<string, Record<string, unknown>>();
  let id = 0;
  async function send(method: string, params = {}) {
    socket.send(JSON.stringify({ method: `Debugger.${method}`, params, id: ++id }));
    while (true) {
      const message = await next();
      if (message.method === "Debugger.scriptParsed") {
        const script = message.params;
        record(script);
        assert(typeof script.url === "string");
        if (!script.url.startsWith(`${resolve("author")}/`)) continue;
        assert(!scripts.has(script.url));
        scripts.set(script.url, script);
        continue;
      }
      if (message.method === "Debugger.resumed" && method === "resume") continue;
      assert.equal(message.id, id, JSON.stringify(message));
      record(message.result);
      return message.result;
    }
  }
  return { send, scripts, next };
}

type Session = ReturnType<typeof debuggerSession>;

async function source(session: Session, name: string, text: string) {
  const path = resolve("author", name);
  const script = session.scripts.get(path);
  assert(script && typeof script.scriptId === "string");
  const { scriptId, sourceMapURL } = script;
  assert.equal(script.sourceURL, path);
  const prefix = "data:application/json;base64,";
  assert(typeof sourceMapURL === "string" && sourceMapURL.startsWith(prefix));
  const payload = JSON.parse(Buffer.from(sourceMapURL.slice(prefix.length), "base64").toString());
  // Bun's inline map uses a cwd-rooted source, while scriptParsed uses the absolute path.
  assert.deepEqual(payload.sources, [`/author/${name}`]);
  assert.deepEqual(payload.sourcesContent, [text]);
  const map = new SourceMap(payload);
  const { scriptSource } = await session.send("getScriptSource", { scriptId });
  const suffix = `\n//# sourceMappingURL=${sourceMapURL}\n//# sourceURL=${path}\n`;
  assert(typeof scriptSource === "string" && scriptSource.endsWith(suffix));
  return { scriptId, map, output: scriptSource.slice(0, -suffix.length) };
}

async function bind(session: Session, text: string) {
  const { map, output, scriptId } = await source(session, "shade.ts", text);
  const line = text.split("\n").indexOf("  return { score: value * 2 };");
  assert(line >= 0);
  for (const [lineNumber, generated] of output.split("\n").entries()) {
    const columnNumber = generated.search(/\S/);
    if (columnNumber < 0) continue;
    const hit = map.findEntry(lineNumber, columnNumber);
    if (!("originalLine" in hit) || hit.originalLine !== line || hit.originalColumn !== 2) continue;
    assert.equal(hit.originalSource, "/author/shade.ts");
    const location = { scriptId, lineNumber, columnNumber };
    const { actualLocation, breakpointId } = await session.send("setBreakpoint", { location });
    assert.deepEqual(actualLocation, location);
    assert(typeof breakpointId === "string");
    return { location, breakpointId, line };
  }
  assert.fail("no executable mapping for shade.ts return");
}

export async function inspect(socket: WebSocket, factory: string, handler: string, invoke: () => void) {
  const session = debuggerSession(socket);
  await new Promise<void>((open, reject) => {
    socket.onopen = () => open();
    socket.addEventListener("close", () => reject(Error("inspector connection failed")), { once: true });
  });
  await session.send("enable");
  await session.send("setBreakpointsActive", { active: true });
  const caller = await source(session, "factory.generated.ts", factory);
  await assert.rejects(source(session, "shade.ts", `${handler} // stale`), assert.AssertionError);
  const { location, breakpointId, line } = await bind(session, handler);
  invoke();
  const { method, params } = await session.next();
  assert.equal(method, "Debugger.paused");
  record(params);
  assert.equal(params.reason, "Breakpoint");
  assert.deepEqual(params.data, { breakpointId });
  assert(Array.isArray(params.callFrames));
  const [frame] = params.callFrames;
  assert.equal(frame.functionName, "shade");
  assert.deepEqual(frame.location, location);
  // Bun can insert async machinery between the handler and provider.
  const provider = params.callFrames.find((item) => item.location.scriptId === caller.scriptId);
  assert(provider, JSON.stringify(params.callFrames.map((item) => [item.functionName, item.location])));
  assert.equal(provider.functionName, "invoke");
  const evaluation = await session.send("evaluateOnCallFrame", { callFrameId: frame.callFrameId, expression: "value", returnByValue: true });
  assert.equal(evaluation.wasThrown, false);
  record(evaluation.result);
  assert.equal(evaluation.result.value, 7);
  await session.send("resume");
  console.log(`Breakpoint author/shade.ts:${line + 1}:3 value=7 resumed`);
}
