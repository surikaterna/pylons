import { deepStrictEqual, equal, notEqual, ok } from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import type { Response as BrowserResponse, Page } from "playwright-core";
import { filename, pin } from "../artifacts/operator.ts";

const path = `/artifacts/${filename}`;
export const html = '<!doctype html><link rel="icon" href="data:,"><script type="module" src="/host.js"></script>';
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export async function bundle() {
  const build = await Bun.build({
    entrypoints: ["federated/client.ts"],
    target: "browser",
    metafile: true,
    define: { "process.env.NODE_ENV": '"development"' },
  });
  const [script] = build.outputs;
  ok(build.success && script && build.outputs.length === 1 && build.metafile);
  const inputs = Object.keys(build.metafile.inputs).map((file) => relative(resolve("../../.."), resolve(file)));
  const runtime =
    /^(packages\/(contracts|core|loader-mf)\/src\/|node_modules\/(@module-federation\/(runtime|runtime-core|sdk|error-codes)|react|react-dom|scheduler)\/)/;
  const local = [
    "federated/client.ts",
    "artifacts/bridge.ts",
    "artifacts/install.ts",
    "artifacts/operator.ts",
    "browser/consumers.tsx",
    "implementation.ts",
    "order-editor.ts",
    "runtime/channel.ts",
    "runtime/resolver.ts",
    "ui/host.tsx",
    "ui/session.ts",
    "ui/vanilla.ts",
  ];
  deepStrictEqual(inputs.filter((file) => !runtime.test(file)).sort(), local.map((file) => `experiments/customer-workspace/composition/${file}`).sort());
  ok(inputs.includes("packages/loader-mf/src/browser.ts") && inputs.includes("packages/core/src/index.ts"));
  deepStrictEqual(
    inputs.filter((file) => /\/react\/index\.js$/.test(file)),
    ["node_modules/react/index.js"],
  );
  equal(inputs.filter((file) => /\/react\/cjs\/react\.(development|production)\.js$/.test(file)).length, 1);
  deepStrictEqual(
    Object.values(build.metafile.outputs).map(({ imports }) => imports),
    [[]],
  );
  const bytes = Buffer.from(await script.arrayBuffer());
  console.log(`Host closure: ${inputs.length} inputs, one React, no editor implementation, SHA256 ${hash(bytes)}`);
  return { bytes, inputs: inputs.sort() };
}

function artifact(corrupt: boolean) {
  const bytes = readFileSync(`artifacts/release/public/${filename}`);
  equal(bytes.length, pin.bytes);
  equal(hash(bytes), pin.digest);
  if (corrupt) {
    const offset = bytes.indexOf("Order ");
    ok(offset >= 0);
    bytes.write("Other ", offset);
    equal(bytes.length, pin.bytes);
    notEqual(hash(bytes), pin.digest);
  }
  return bytes;
}

function record(page: Page) {
  const requested: string[] = [];
  const responses: BrowserResponse[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("requestfailed", (request) => errors.push(request.url()));
  page.on("request", (request) => requested.push(`${request.method()} ${request.url()}`));
  page.on("response", (response) => responses.push(response));
  return { requested, responses, errors };
}

function serve(host: Buffer, corrupt: boolean) {
  const files = new Map([
    ["/", Buffer.from(html)],
    ["/host.js", host],
    [path, artifact(corrupt)],
  ]);
  const served: string[] = [];
  const gate = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      served.push(`${request.method} ${request.url}`);
      const url = new URL(request.url);
      const bytes = files.get(url.pathname);
      if (!bytes || url.search || request.method !== "GET") return new Response(null, { status: 404 });
      if (url.pathname === path) await gate.promise;
      const mime = url.pathname === "/" ? "text/html" : "text/javascript";
      return new Response(new Uint8Array(bytes), { headers: { "content-type": mime, "cache-control": "no-store" } });
    },
  });
  return { origin: server.url.origin, files, served, release: () => gate.resolve(), stop: () => server.stop(true) };
}

export function fixture(page: Page, host: Buffer, corrupt: boolean) {
  const { origin, files, served, release, stop } = serve(host, corrupt);
  const { requested, responses, errors } = record(page);
  async function check(transfer: boolean) {
    const urls = ["/", "/host.js", ...(transfer ? [path] : [])].map((file) => origin + file);
    deepStrictEqual(
      served,
      urls.map((url) => `GET ${url}`),
    );
    if (transfer && !corrupt) {
      const blob = responses.at(-1)?.url();
      ok(blob);
      ok(blob.startsWith(`blob:${origin}/`));
      urls.push(blob);
    }
    deepStrictEqual(
      requested,
      urls.map((url) => `GET ${url}`),
    );
    deepStrictEqual(
      responses.map((response) => response.url()),
      urls,
    );
    for (const response of responses) {
      equal(response.status(), 200);
      if (response.url().startsWith("blob:")) continue;
      equal(response.headers()["content-encoding"], undefined);
      const body = await response.body();
      deepStrictEqual(body, files.get(new URL(response.url()).pathname));
      if (response.url() === origin + path) equal(hash(body) === pin.digest, !corrupt);
    }
    deepStrictEqual(errors, []);
    return Buffer.byteLength(html) + host.length + (transfer ? pin.bytes : 0);
  }
  return { origin, check, release, stop };
}
