import type { Runtime } from "@pylons/core";
import type { localSession } from "./fixture-context.js";
import type { TitleAction } from "./title-actions.js";
import { isTitleInput, isTitleOutput } from "./title-contract.js";

type DispatchResult =
  | { readonly ok: true; readonly output: string }
  | { readonly ok: false; readonly phase: "authorization" | "input" | "demand" | "invoke" | "output"; readonly code: string };

export const denied: DispatchResult = { ok: false, phase: "authorization", code: "denied" };
const cancelled: DispatchResult = { ok: false, phase: "invoke", code: "cancelled" };

export async function dispatchTitle(
  runtime: Pick<Runtime, "demand" | "invoke">,
  session: ReturnType<typeof localSession>,
  { provider }: TitleAction,
  input: unknown,
  invocation = session.invocation(),
): Promise<DispatchResult> {
  if (!invocation) return denied;
  const allowed = session.isEditor;
  if (!allowed()) return denied;
  if (invocation.cancellation.cancelled) return cancelled;
  if (!isTitleInput(input)) return { ok: false, phase: "input", code: "invalid-input" };
  // Demand may load code, but permission to load is not permission to invoke after it completes.
  const ready = await runtime.demand(provider, invocation.cancellation);
  if (!allowed()) return denied;
  if (invocation.cancellation.cancelled) return cancelled;
  if (!ready.success) return { ok: false, phase: "demand", code: ready.error.code };
  const result = await runtime.invoke(provider, input, invocation);
  if (!allowed()) return denied;
  if (invocation.cancellation.cancelled) return cancelled;
  if (!result.success) return { ok: false, phase: "invoke", code: result.error.code };
  return isTitleOutput(result.data) ? { ok: true, output: result.data } : { ok: false, phase: "output", code: "invalid-output" };
}
