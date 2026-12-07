import { mock } from "bun:test";
import { startFixture } from "../apps/fixture-server/main.js";
import { get } from "./demo-assert.js";

const start = startFixture;
const fault = process.env.PYLONS_TEST_MANAGED_FAULT;

mock.module("../apps/fixture-server/main.js", () => ({
  async startFixture(port: number, horizon: number) {
    const fixture = await start(port, horizon);
    if (fault?.startsWith("metadata/") || fault?.startsWith("catalog/")) fixture.fail(fault);
    return {
      ...fixture,
      async stop() {
        await fixture.stop();
        process.send?.({ fixture: fixture.origin, trace: fixture.trace });
      },
    };
  },
}));

const nativeFetch = fetch;
globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (!(input instanceof URL) || input.pathname !== "/__demo" || typeof init?.body !== "string") return nativeFetch(input, init);
    const command: unknown = JSON.parse(init.body);
    const op = get(command, "op");
    const tenant = get(command, "tenant") ?? "a";
    if (op === "security" && fault === `security/${tenant}`) {
      // Revoke only after discovery, so the real compiled host returns a blocked startup.
      await nativeFetch(input, { ...init, body: JSON.stringify({ op: "revoke", tenant }) });
    }
    const response =
      op === "discover" && fault === `command/${tenant}` ? new Response("SECRET_ERROR_SENTINEL", { status: 503 }) : await nativeFetch(input, init);
    const success = op === "security" ? get(await response.clone().json(), "success") : undefined;
    process.send?.({ server: input.origin, op, tenant, status: response.status, success });
    return response;
  },
  { preconnect: nativeFetch.preconnect },
);
