import { strict as assert } from "node:assert";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

const cli = join(import.meta.dir, "../src/cli.ts");
export const origin = "http://127.0.0.1:41234";

export async function scratch(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp("/tmp/opencode/pylons-dev-fixture.");
  try {
    await cp(join(import.meta.dir, "../fixtures"), root, { recursive: true });
    await run(root);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

export async function command(root: string, args: string[], entry = cli) {
  const result = Bun.spawn([process.execPath, entry, "--root", root, ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, status] = await Promise.all([new Response(result.stdout).text(), new Response(result.stderr).text(), result.exited]);
  return { stdout, stderr, status };
}

export async function firstLine(stream: ReadableStream<Uint8Array>, diagnostics: Promise<string>): Promise<unknown> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (!text.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) assert.fail(`Devhost exited before ready: ${await diagnostics}`);
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text.slice(0, text.indexOf("\n")));
  } finally {
    reader.releaseLock();
  }
}

export async function withHost(
  root: string,
  run: (base: string, startup: unknown) => Promise<void>,
  { entry = cli, inputs = ["**/*", "b"] } = {},
): Promise<string> {
  const child = Bun.spawn([process.execPath, entry, "--root", root, "--origin", origin, ...inputs], { stdout: "pipe", stderr: "pipe" });
  const stderr = new Response(child.stderr).text();
  let base: string | undefined;
  try {
    const watchdog = setTimeout(() => child.kill(), 6000);
    const startup = await firstLine(child.stdout, stderr).finally(() => clearTimeout(watchdog));
    assert(startup && typeof startup === "object" && "url" in startup && typeof startup.url === "string");
    base = startup.url;
    assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
    await run(base, startup);
  } finally {
    child.kill();
    assert.equal(await child.exited, 0, await stderr);
    const diagnostics = await stderr;
    if (diagnostics) console.log(`Devhost diagnostics:\n${diagnostics.trimEnd()}`);
  }
  if (base) await assert.rejects(fetch(`${base}/catalog`, { signal: AbortSignal.timeout(1000) }));
  return stderr;
}

export async function until(find: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 75; attempt++) {
    if (await find()) return;
    await Bun.sleep(50);
  }
  assert.fail("Timed out waiting for expected publication");
}
