// Ordinary packed editor with server-issued catalog grants. See docs/size.md.
export const editorSha256 = "73088e2bf92c0301090bdc1f5adea7ed955a02a584412bafb0e2f7c403a4fe4d";

export const modes = ["without-dev", "with-dev-disabled"] as const;
export const states = ["slug-initial", "title-staged", "slug-first-approved", "title-initial", "slug-staged", "title-first-approved"] as const;
export type State = (typeof states)[number];
export type Mode = (typeof modes)[number];
export type EditorObservation = { mode: Mode; state: State; bytes: number; sha256: string };

export function fixedPinResult(observations: readonly EditorObservation[]) {
  const mismatches = observations.filter(({ sha256 }) => sha256 !== editorSha256);
  const complete =
    observations.length === modes.length * states.length &&
    modes.every((mode) => states.every((state) => observations.some((entry) => entry.mode === mode && entry.state === state)));
  return {
    status: mismatches.length ? "fail" : complete ? "pass" : "incomplete",
    expected: editorSha256,
    observed: observations.length,
    complete,
    mismatches,
  };
}
