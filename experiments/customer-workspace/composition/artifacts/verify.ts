import { deepStrictEqual, equal, ok, rejects, throws } from "node:assert/strict";
import { runInNewContext } from "node:vm";
import type { ArtifactLoader } from "@pylons/contracts";
import { fromAbortSignal } from "../../../../packages/contracts/src/abort.ts";
import { loader } from "../../../../packages/loader-mf/src/loader.ts";
import type { LoaderOptions } from "../../../../packages/loader-mf/src/types.ts";
import { OrderEditor } from "../order-editor.ts";
import { editorWire } from "./bridge.ts";
import { install } from "./install.ts";
import { release } from "./operator.ts";

async function oneShot() {
  const wire = editorWire(() => null);
  const request = wire.request(() => true);
  const make = () => ({ implementation: () => null, dispose() {} });
  const { enter } = request.hostContext;
  await enter(async (offer) => {
    ok(offer(make));
    equal(offer(make), false);
    return true;
  });
  equal(request.finish(), undefined);
  throws(() => enter(async () => true));
  const late = wire.request(() => true);
  const accepted = await late.hostContext.enter(async (offer) => {
    await Promise.resolve();
    return offer(make);
  });
  equal(accepted, false);
  equal(late.finish(), undefined);
  const stale = wire.request(() => false);
  throws(() => stale.hostContext.enter(async () => true));
  const nested = wire.request(() => {
    throws(() => nested.hostContext.enter(async () => true));
    return true;
  });
  ok(await nested.hostContext.enter(async (offer) => offer(make)));
  equal(nested.finish(), make);
  equal(nested.finish(), undefined);
}

async function rejectDrift(loaded: ArtifactLoader, options: LoaderOptions) {
  const [mapping] = options.mappings;
  ok(mapping);
  const { host, definition, binding: approved } = mapping;
  const [extension] = definition.extensions;
  ok(extension);
  const cancellation = fromAbortSignal(new AbortController().signal);
  for (const binding of [
    { ...approved, locator: `${approved.locator}?other` },
    { ...approved, artifactVersion: "browser-2" },
    { ...approved, integrity: { ...approved.integrity, digest: "0".repeat(64) } },
  ]) {
    const result = await loaded.load({ host, definition, extension, binding, cancellation });
    deepStrictEqual(result, { success: false, error: { code: "denied" } });
  }
}

export async function verify(script: string) {
  await oneShot();
  const diagnostics = { write() {} };
  throws(() => release(80, diagnostics));
  const { options, plan } = release(8080, diagnostics);
  let evaluations = 0;
  // Only transport/evaluation is synthetic. Use the actual pinned container, not the TS factory.
  const loaded = loader(options, ["browser"], async ({ container, expose }) => {
    evaluations++;
    const module: unknown = await runInNewContext(`${script}\n${container}.get(${JSON.stringify(expose)}).then(load => load())`);
    return module;
  });
  await rejectDrift(loaded, options);
  const { runtime, acquire } = await install(plan, loaded, ({ label, value }) => `${label}:${value}`, diagnostics);
  equal(evaluations, 0);
  const controller = new AbortController();
  const ref = OrderEditor.implementation;
  const first = await acquire(ref, fromAbortSignal(controller.signal));
  const second = await acquire(ref, fromAbortSignal(new AbortController().signal));
  equal(evaluations, 1);
  const props = { orderId: "42", value: "draft", onChange() {} };
  equal(await first.use((editor) => editor(props)), "Order 42:draft");
  const withdrawals: string[] = [];
  first.onWithdraw(() => withdrawals.push("first"));
  second.onWithdraw(() => withdrawals.push("second"));
  controller.abort();
  await rejects(first.use((editor) => editor(props)));
  equal(await second.use((editor) => editor(props)), "Order 42:draft");
  ok((await runtime.revoke()).success);
  await rejects(second.use((editor) => editor(props)));
  deepStrictEqual(withdrawals, ["first", "second"]);
  ok((await runtime.shutdown()).success);
}
