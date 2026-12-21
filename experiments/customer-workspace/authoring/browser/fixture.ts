import { deepStrictEqual, equal, notEqual, ok } from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import type { Response as BrowserResponse, Page } from "playwright-core";
import { pins } from "../artifacts/operator.ts";
import { extract } from "../extract/index.ts";

export type Remote = keyof typeof pins;
const path = (id: string) => `/artifacts/customer_${id}.js`;
export const html = '<!doctype html><link rel="icon" href="data:,"><script type="module" src="/host.js"></script>';
export const discovery = JSON.stringify(extract().definition);

export async function browserBuild(entry: "client" | "control" | "consumer") {
  const build = await Bun.build({ entrypoints: [`browser/${entry}.ts`], target: "browser", metafile: true });
  const [script] = build.outputs;
  ok(build.success && script && build.outputs.length === 1 && build.metafile);
  const inputs = Object.keys(build.metafile.inputs).map((file) => relative(resolve("../../.."), resolve(file)));
  const sources = [`browser/${entry}.ts`, "artifacts/operator.ts"];
  if (entry !== "control") sources.push("runtime/host.ts", "runtime/guards.ts");
  if (entry === "consumer") sources.push("browser/control.ts");
  const local = sources.map((file) => `experiments/customer-workspace/authoring/${file}`);
  const runtime = /^(packages\/(contracts|core|loader-mf)\/src\/|node_modules\/@module-federation\/(runtime|runtime-core|sdk|error-codes)\/)/;
  deepStrictEqual(inputs.filter((file) => !runtime.test(file)).sort(), local.sort());
  ok(inputs.includes("packages/loader-mf/src/browser.ts") && inputs.includes("packages/core/src/index.ts"));
  deepStrictEqual(
    Object.values(build.metafile.outputs).map(({ imports }) => imports),
    [[]],
  );
  ok(inputs.some((file) => file.startsWith("node_modules/@module-federation/runtime/")));
  return { inputs: inputs.sort(), bytes: Buffer.from(await script.arrayBuffer()) };
}

export async function bundle() {
  const { inputs, bytes } = await browserBuild("client");
  console.log(`Host closure: ${inputs.length} inputs, only RC2, MF and four host sources`);
  return bytes;
}

function routes(host: Buffer, corrupt: boolean) {
  const files = new Map([
    ["/", Buffer.from(html)],
    ["/host.js", host],
    ["/definition.json", Buffer.from(discovery)],
  ]);
  for (const [id, pin] of Object.entries(pins)) {
    const bytes = readFileSync(`artifacts/release/customer_${id}/public/customer_${id}.js`);
    equal(bytes.length, pin.bytes);
    equal(createHash("sha256").update(bytes).digest("hex"), pin.digest);
    if (corrupt && id === "records") {
      const offset = bytes.indexOf("Ada");
      ok(offset >= 0);
      bytes.write("Eve", offset);
      equal(bytes.length, pin.bytes);
      notEqual(createHash("sha256").update(bytes).digest("hex"), pin.digest);
    }
    files.set(path(id), bytes);
  }
  return files;
}

function browserPaths(origin: string, paths: string[], requested: string[], corrupt: boolean) {
  const blobs = requested.filter((url) => url.startsWith(`GET blob:${origin}/`)).map((url) => url.slice(4));
  const urls = paths.flatMap((file) => {
    const url = origin + file;
    if (corrupt || !file.startsWith("/artifacts/")) return [url];
    const blob = blobs.shift();
    ok(blob, `missing verified script for ${file}`);
    return [url, blob];
  });
  deepStrictEqual(
    requested,
    urls.map((url) => `GET ${url}`),
  );
  return urls;
}

export function fixture(page: Page, host: Buffer, corrupt: boolean) {
  const files = routes(host, corrupt);
  const served: string[] = [];
  const requested: string[] = [];
  const responses: BrowserResponse[] = [];
  const errors: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      served.push(`${request.method} ${request.url}`);
      const url = new URL(request.url);
      const bytes = files.get(url.pathname);
      if (!bytes || url.search || request.method !== "GET") return new Response(null, { status: 404 });
      const mime = url.pathname === "/" ? "text/html" : url.pathname.endsWith(".json") ? "application/json" : "text/javascript";
      return new Response(new Uint8Array(bytes), { headers: { "content-type": mime, "cache-control": "no-store" } });
    },
  });
  const origin = server.url.origin;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => requested.push(`${request.method()} ${request.url()}`));
  page.on("response", (response) => responses.push(response));

  async function check(remotes: Remote[]) {
    const paths = ["/", "/host.js", "/definition.json", ...remotes.map(path)];
    const expected = paths.map((file) => `GET ${origin}${file}`);
    deepStrictEqual(served, expected);
    const urls = browserPaths(origin, paths, requested, corrupt);
    deepStrictEqual(
      responses.map((response) => response.url()),
      urls,
    );
    for (const response of responses) {
      equal(response.status(), 200);
      if (response.url().startsWith("blob:")) continue;
      const body = await response.body();
      deepStrictEqual(body, files.get(new URL(response.url()).pathname));
    }
    deepStrictEqual(errors, []);
  }
  return { origin, check, stop: () => server.stop(true) };
}
