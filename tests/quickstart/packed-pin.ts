// Ordinary packed editor with server-issued catalog grants. See docs/size.md.
export const editorSha256 = "67edeccfd6170913baf89c45bbe51e35e9c7f58cd327ffe47feb8a1330f0e3d4";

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
