import { mock } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFixture } from "../apps/fixture-server/main.js";
import { get } from "./demo-assert.js";

const scratch = process.env.PYLONS_TEST_MANAGED_RACE;
const mode = process.env.PYLONS_TEST_MANAGED_MODE;
const hold = "metadata/server/b";
const start = startFixture;

if (scratch && process.argv[1]?.endsWith("/hosts/server.js")) {
  const log = console.log;
  console.log = (line: string) => {
    const receipt: unknown = JSON.parse(line);
    writeFileSync(join(scratch, "child"), JSON.stringify({ url: get(receipt, "url"), pid: process.pid }));
    if (mode !== "receipt") log(line);
  };
} else if (scratch) {
  mock.module("../apps/fixture-server/main.js", () => ({
    async startFixture(port: number, horizon: number) {
      const fixture = await start(port, horizon);
      if (mode !== "receipt") fixture.hold(hold);
      writeFileSync(join(scratch, "fixture"), fixture.origin);
      const ticket = setInterval(() => {
        if (fixture.requests.includes(hold)) writeFileSync(join(scratch, "held"), "1");
        if (!existsSync(join(scratch, "release"))) return;
        writeFileSync(join(scratch, "before"), JSON.stringify(fixture.requests));
        fixture.release(hold);
        clearInterval(ticket);
      }, 5).unref();
      return {
        ...fixture,
        async stop() {
          clearInterval(ticket);
          await fixture.stop();
          writeFileSync(join(scratch, "finished"), JSON.stringify(fixture.requests));
        },
      };
    },
  }));
  if (mode === "held") delayAbortedDiscovery(scratch);
}

function delayAbortedDiscovery(scratch: string): void {
  const nativeFetch = fetch;
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const result = nativeFetch(input, init);
      if (!(input instanceof URL) || input.pathname !== "/__demo" || typeof init?.body !== "string") return result;
      const command: unknown = JSON.parse(init.body);
      if (get(command, "op") !== "discover" || get(command, "tenant") !== "b") return result;
      return result.finally(async () => {
        // Model a pending startup adapter that does not return on cancellation.
        while (!existsSync(join(scratch, "release"))) await Bun.sleep(5);
      });
    },
    { preconnect: nativeFetch.preconnect },
  );
}
