const guidance = {
  cancelled: "Action cancelled. Run it again to load a new frame and re-arm the breakpoint.",
  revoked: "Action interrupted by the local role change. Return to Editor and run it again.",
  replaced: "The action frame changed. Run the action again and re-arm the breakpoint in the selected frame.",
  disconnected: "Dev producer disconnected. Restart the launcher and open its new editor URL.",
  authority: "Dev producer no longer matches the launcher’s approved slots. Open a freshly approved dev session.",
  snapshot: "Dev producer returned an invalid publication snapshot. Open a new dev session.",
  resync: "Dev publication history changed during the action. Run the action again when the editor catches up.",
};

export class DevStop extends Error {
  constructor(readonly code: keyof typeof guidance) {
    super(guidance[code]);
  }
}
