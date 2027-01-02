# Edit and debug a title action in the real title editor

This is the opt-in local developer path. The default [installation walkthrough](../examples/host-plugin-quickstart/README.md)
serves independently approved, packed Module Federation artifacts. It does not
load the dev entry, Vite, the devhost, or author source. Vite loads the
`factory` exported by each author's `handler.ts`. The MF build generates
its own entry using the same provider adapter and service function.

## Cold checkout

First run the [local scratch setup](validation.md#local-scratch-setup)
to prepare or check `/tmp/opencode`. From the Pylons worktree, put installed
Bun **1.4.2** on `PATH`. Use the Vite
**5.4.21** already pinned in `bun.lock`. Chromium is installed separately,
not downloaded by the scripts.

```sh
bun --version  # 1.4.2
bun install --frozen-lockfile
bun run typecheck
bun examples/host-plugin-quickstart/dev/run.ts
```

The launcher prints **Title editor**, **Devhost**, and **Edit**. Open the
**Title editor** URL, not the producer URL. There are two separate loopback
hosts; the launcher binds the producer's allowed browser origin and the
editor's approved peer together. It copies the real authors into an owned
scratch directory and links the already-installed dependencies for editor
types. You should not need to copy files or pass a peer URL yourself. Ctrl-C
stops both servers and removes the scratch copy; save any wanted edits
elsewhere first.

1. In Chromium, open DevTools and enable JavaScript source maps. Open
   **Title actions**. Both actions are listed without fetching either
   executable. Set the role to **Read only** and click **Convert to title
   case**: it is denied. Set it back to **Editor**.
2. Enter `My First Post` and click **Convert to title case**. The first
   result is `My First Post`; only that action is loaded. Under **Action
   diagnostics**, see its selected digest.
3. Focus the title field again. Open the printed **Edit** path in your
   text editor, change `initial.toUpperCase()` to `initial.toLowerCase()`,
   and save. Wait for a new `selected` diagnostic without clicking an action.
   The title text, focus, and document are unchanged; the old realm is
   retired. The slug action is neither rebuilt nor loaded.
4. In DevTools **Sources**, find the newly loaded original `convertTitle.ts`
   under `pylons-source:///@pylons-demo/title-case/author/title-case/convertTitle.ts`
   (`Ctrl+P` to search). Check that its displayed text has the edit; don't
   choose the generated `blob:` JS file. Set a breakpoint at line 7, column 17
   on `return result.length > 200 ? "" : result;`. Click the real
   **Convert to title case** button. At the pause, inspect `title`
   (`My First Post`) and `result` (`my first post`), then resume.
5. To see last-good behavior, introduce a syntax error in the scratch file
   and save. The producer logs a build error; there is no publication and
   the last good action still works. Correct and save to continue. Switch
   to **Read only** to revoke the selected realm and pending work.

The original path is stable across builds; the individual Blob and frame
are not. There is no timed debug grant to renew and no action deadline
while you are paused inside the handler. Resume to receive the original
click's result. **Cancel title action** is available while a click is pending:
it discards the result and retires that action's frame, without retrying.
If DevTools is still paused, resume it. A new deliberate click can load
a new frame; re-select the original source and re-arm the breakpoint there.
Switching to **Read only** cancels pending work, and returning to **Editor**
does not load anything. Closing or leaving the page, replacing the selected
frame, and losing the producer also interrupt pending work.

The pause guarantee is for the running handler, not module loading or
factory activation. Policy, fetch, frame startup, activation, and cleanup
still have bounds. A debugger pause may also block the renderer that would
prepare a replacement: resume or cancel before relying on a save to select
another frame.
Do not use the generated JS or a console call as a substitute for the real
action. Dev follows the producer feed, so it intentionally omits **Refresh
title actions**; the ordinary editor still offers that metadata refresh. The
ordinary editor retains its last applied plan when a metadata read is
unavailable, not uncached artifact bytes, and keeps finite invocation bounds.

## Required QA gate

Complete the same [local scratch setup](validation.md#local-scratch-setup)
before running QA on a fresh machine:

```sh
bun test tests/quickstart/dev-launcher.test.ts
bun run test:quickstart:dev-browser
bun run test:quickstart:packed
bun tests/quickstart/dev-human.ts  # allow >2 minutes for the real CDP pause
```

The launcher tests need Linux `unshare` and enabled user and PID namespaces.
Root `bun run test:e2e` runs the dev browser gate before the packed gate. The
dev browser gate starts the actual opt-in editor and independent producer,
drives its menu in Chromium, and closes the producer. Chromium CDP resolves a
requested original TS line from the verified script's inline map, checks edited
`sourcesContent` and the script digest, and records the actual breakpoint
pause and locals during the next real click. CDP works in generated
coordinates internally; the test does not specify generated line numbers
or run a synthetic preparation invocation. It also checks denied demand,
sibling isolation, broken saves, superseded fetch cancellation, rejected
activation, same-length tampering with the original ETag, and bounded
cleanup of the owned frames, ports and parent port listeners. It interrupts
an actual pause via Cancel, role switch, and real producer shutdown, then
observes late replies without showing them or replaying the interrupted
click. It also exercises replacement and page exit with a pending provider.
The retention trace uses a separate real HTTP worker with deterministic build
history. It holds an editor and read-only peer past the 128-event window, then
holds an artifact request until its body falls out of the 48-body window.
Both recover to the latest approved build without loading cold siblings or
replaying a click. It also checks a missing current body and loss of approval
for an idle sibling.
The elapsed-time probe runs the documented launcher separately, advances the
browser clock by **61 simulated minutes** (including a scheduled watch poll),
then holds an actual original-source breakpoint for **126 real seconds**
before resuming to the real result exactly once. It also checks launcher
SIGINT cleanup. These are not general heap or leak tests. `PYLONS_CHROMIUM`
may override `/usr/bin/chromium` for both dev proofs. The packed proof builds
the unchanged baseline author sources and runs the normal install with no
devhost reachable, including both invocation orders and a fixed editor hash. See
[qualification status](validation.md#separate-size-and-pin-qualification)
before interpreting that assertion for the lifetime candidate.

## Boundary and limits

- The local operator file pins definitions, browser slots, and capabilities.
  The dev entry checks the producer's normalized definitions against those
  approvals; a catalog or feed cannot add a slot. The launcher owns the
  exact loopback peer, and authorization to follow an executable slot comes
  only from a valid click in the page's current **Editor** role. Merely
  reading a catalog or switching roles does not demand code. A newer
  observed publication for a demanded slot prepares automatically if its
  digest is not already active; a failed candidate waits for a new
  publication. Role revocation or a lost peer
  closes the local selection. If the producer process stopped, restart the
  launcher and use its new URL.
- No restart is required when the producer's rolling windows fill. A typed
  expired cursor or missing exact artifact starts one fresh catalog read;
  outdated polls and candidate work are fenced. The editor rechecks all
  launcher approvals and accepts only a coherent snapshot at or beyond its
  observed cursor. If the peer no longer matches the approvals, it closes
  the selection instead of retaining a frame. A current body that still
  cannot be fetched is not retried without a newer publication for that
  slot. A revert to the same digest counts if that slot was republished;
  sibling-only progress does not.
- Catch-up prepares only the latest build for a previously demanded slot
  that is still authorized. Unchanged live siblings keep their frames, and
  untouched slots and readers only update metadata. The title, focus and last
  displayed result remain in the page; the editor does not rerun an action
  or navigate. If an action was in progress, run it again after catch-up.
- The peer supplies the expected path, byte count and SHA-256. The editor
  streams at most the approved length (up to 512 KiB), requires that exact
  length and verifies SHA-256 before creating a frame. The transferred
  buffer is used to create the imported Blob without rewriting or refetching
  it. A digest binds bytes to the local descriptor; it is not publisher
  authentication and an untrusted peer could supply a different descriptor.
- One disposable opaque-origin frame owns one Core runtime, factory, and
  module cache. The parent bridge carries approved public metadata and
  bytes, bounded title text, and narrow results, not the parent invocation
  context. The parent checks its local role and owns cancellation; the frame
  supplies only its own cancellation link and a trusted local snapshot under
  `@pylons/core/local-debug`. The worker awaits `runtime.prepared` for the
  fixed local plan, then explicitly demands its provider before reporting ready.
  Frame retirement cancels the lifetime; a retired frame cannot accept a
  replacement plan. This does not promote any serialized source plan or
  bypass the packed host's policy.
  The frame runs the existing factory and registration ABI.
  Preparation only loads and activates; it never invokes the action.
  Production version reservations are neither touched nor cleared.
- Promotion is to the most recent **observed** candidate; rapid saves may
  coalesce and changes observed later can supersede an earlier selection.
  An invocation on a previously good generation may be cancelled during
  retirement; a result received after the selection changes is discarded.
  Shutdown is best effort; after a deadline the frame is detached even if
  cleanup is uncooperative. Document unload can interrupt asynchronous
  cleanup. Realm disposal is not proof of immediate garbage collection or
  reversal of a plugin's already performed side effects. Keep this on
  loopback, use only trusted source, and do not put secrets in title input
  or author source. This is not a hostile-code sandbox or a production
  authorization, hot-unload, or trust protocol.

## Reference provenance

The digest/stream checks, producer stdout handoff and original-TS CDP
mapping adapt selected ideas from the audited `devhost-spike` candidate
(untracked files at HEAD `49f5f4722003ecc82e1ff10778cb271a9e76f85a`).
The following byte hashes were checked against `final-ledger.tsv`, SHA-256
`bc3f660778f38fa5c64f5c014a61ee29a49476ffceacd78369960f7963c27020`:

| Candidate source | Verified SHA-256 |
| --- | --- |
| `tests/devhost/peer.ts` | `05d947186213704a1cdaa70996168b1b10fe05389f9fa20353cc1f880d7a5ad8` |
| `tests/devhost/processes.ts` | `fde8fd50caac75826b61289759f4de159b6f65a5ee611a9cecefc5db2ecbdd8f` |
| `tests/devhost/debugger.ts` | `812fd5059b352acda285466218c5cdefa549ec663a255ee08948b5c9a85427a1` |
| `tests/devhost/browser-proof.ts` | `62d1b4e32db765449d490452b2b557ff1c2a743844c7b40b241f797abd97749a` |

No fixture harness, sibling worktree, or external evidence file is used
at runtime.
