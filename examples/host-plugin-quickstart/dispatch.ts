import type { Runtime } from "@pylons/core";
import { localContext, type localSession } from "./fixture-context.js";
import type { TitleAction } from "./title-actions.js";
import { isTitleInput, isTitleOutput } from "./title-contract.js";

type DispatchResult =
  | { readonly ok: true; readonly output: string }
  | { readonly ok: false; readonly phase: "authorization" | "input" | "demand" | "invoke" | "output"; readonly code: string };

export async function dispatchTitle(
  runtime: Pick<Runtime, "demand" | "invoke">,
  session: ReturnType<typeof localSession>,
  { provider }: TitleAction,
  input: unknown,
): Promise<DispatchResult> {
  const invocation = session.invocation();
  // Demand can load executable code before core's per-call authority runs.
  if (!session.canRun(localContext, invocation)) return { ok: false, phase: "authorization", code: "denied" };
  if (!isTitleInput(input)) return { ok: false, phase: "input", code: "invalid-input" };
  const ready = await runtime.demand(provider, invocation.cancellation);
  if (!ready.success) return { ok: false, phase: "demand", code: ready.error.code };
  const result = await runtime.invoke(provider, input, invocation);
  if (!result.success) return { ok: false, phase: "invoke", code: result.error.code };
  return isTitleOutput(result.data) ? { ok: true, output: result.data } : { ok: false, phase: "output", code: "invalid-output" };
}
