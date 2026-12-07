import { resolve } from "node:path";
import { authenticate, type Credential } from "../shared/authority.js";
import { object } from "../shared/domain.js";
import type { DemoHost } from "../shared/host.js";
import { readJson } from "../shared/http-json.js";

export async function handle(host: DemoHost, request: Request, stop: () => void): Promise<Response> {
  try {
    const url = new URL(request.url);
    if (url.pathname === "/__demo" && request.headers.get("authorization") === "Bearer demo-operator") {
      const value = await readJson(request);
      return await host.respond(value, (result) => {
        if (object(value) && value.op === "exit") stop();
        return Response.json(result);
      });
    }
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    const credential = authenticate(token);
    if (!credential) return Response.json({ error: "unauthorized" }, { status: 401 });
    const claimed = url.searchParams.get("tenant");
    if (claimed !== null && claimed !== credential.tenant) return Response.json({ error: "denied" }, { status: 403 });
    if (url.pathname === "/metadata") {
      const discovery = await host.discover(credential.tenant);
      return Response.json(discovery.response());
    }
    if (url.pathname === "/validate" || url.pathname === "/fixture-validate") return await validate(host, request, url, token, credential);
    return new Response(null, { status: 404 });
  } catch {
    return Response.json({ error: "request-failed" }, { status: 503 });
  }
}
function discoveryFailure(): Response {
  return Response.json({ code: 2, error: "discovery-failed" }, { status: 503 });
}
async function validate(host: DemoHost, request: Request, url: URL, token: string, credential: Credential): Promise<Response> {
  const discovery = host.describe(credential.tenant).metadata.length ? undefined : await host.discover(credential.tenant);
  if (discovery) {
    const { result, catalog } = discovery.response();
    if (!result.success || catalog.some((ok) => !ok) || !(await host.startup(credential.tenant)).success || !discovery.current()) return discoveryFailure();
  }
  const name = url.searchParams.get("name") ?? "long";
  if (!["short", "long", "empty", "no-reference"].includes(name)) return Response.json({ error: "input-failed" }, { status: 400 });
  const input: unknown =
    url.pathname === "/validate"
      ? await readJson(request)
      : JSON.parse(await Bun.file(resolve(import.meta.dir, `../../tests/demo/documents/${name}.json`)).text());
  if (discovery && !discovery.current()) return discoveryFailure();
  const result = await host.validate(token, input, false, credential.tenant);
  if (discovery && !discovery.current()) return discoveryFailure();
  return Response.json(result, { status: result.code === 0 ? 200 : result.code === 1 ? 422 : 503 });
}
