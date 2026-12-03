import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import type { Command, Reply } from "../../examples/host-plugin-quickstart/dev/bridge.js";

export async function tracePorts(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const data = () => document.documentElement.dataset;
    const counts = { opened: 0, closed: 0, listeningAtClose: 0 };
    const invokes: string[] = [];
    const replies: string[] = [];
    const Native = MessageChannel;
    globalThis.MessageChannel = class extends Native {
      constructor() {
        super();
        counts.opened++;
        const send = this.port1.postMessage.bind(this.port1);
        this.port1.postMessage = (command: Command, transfer?: Transferable[] | StructuredSerializeOptions) => {
          if (command.kind === "prepare") data().prepareKeys = Object.keys(command.data).sort().join(",");
          if (command.kind === "invoke") {
            invokes.push(command.title);
            data().invokes = JSON.stringify(invokes);
          }
          return Array.isArray(transfer) ? send(command, transfer) : send(command, transfer);
        };
        this.port1.addEventListener("message", ({ data: reply }: MessageEvent<Reply>) => {
          if (reply.kind === "invoked" && reply.outcome.success && typeof reply.outcome.data === "string") {
            replies.push(reply.outcome.data);
            data().replies = JSON.stringify(replies);
          }
        });
        const close = this.port1.close.bind(this.port1);
        this.port1.close = () => {
          counts.closed++;
          if (this.port1.onmessage !== null) counts.listeningAtClose++;
          data().ports = JSON.stringify(counts);
          close();
        };
        data().ports = JSON.stringify(counts);
      }
    };
  });
}

export function traceList(page: Page, name: "invokes" | "replies"): Promise<unknown> {
  return page
    .locator("html")
    .getAttribute(`data-${name}`)
    .then((value) => JSON.parse(value ?? "[]"));
}

export async function assertNoDeadline(page: Page) {
  assert.equal(await page.getByText(/start new dev session|debug grant|inspection timed out/i).count(), 0);
  assert.equal(await page.locator("html").getAttribute("data-prepare-keys"), "approvals,binding,bytes,packages");
}
