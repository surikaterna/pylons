# Edit and debug a title action in the real title editor

This is the opt-in local developer path. The default [installation walkthrough](../examples/host-plugin-quickstart/README.md)
serves independently approved, packed Module Federation artifacts. It does not
load the dev entry, Vite, the devhost, or author source. Both paths build the
same named `factory` object in each author's `handler.ts`.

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
4. In DevTools **Sources**, find the newly loaded original `handler.ts`
   under `pylons-source:///@pylons-demo/title-case/author/title-case/handler.ts`
   (`Ctrl+P` to search). Check that its displayed text has the edit; don't
   choose the generated `blob:` JS file. Set a breakpoint on the line
   `return isTitleOutput(result) ? result : invalidInput;`. Click the real
   **Convert to title case** button. At the pause, inspect `title`
   (`My First Post`) and `result` (`my first post`), then resume.
5. To see last-good behavior, introduce a syntax error in the scratch file
   and save. The producer logs a build error; there is no publication and
   the last good action still works. Correct and save to continue. Switch
   to **Read only** to revoke the selected realm and pending work.

The original path is stable across builds; the individual Blob and frame
are not. The opt-in page shows a **one-hour local debug grant** and its
deadline. Every frame, including hot swaps, has that same deadline.
Switching back to **Editor** neither extends it nor loads an action.
At expiry the editor retires the frames and explains why. Click **Start
new dev session**, then run the action as **Editor** to load a new frame
without losing the title. Re-select the original edited source and re-arm
the breakpoint. Starting a new session never runs an action for you.

A real click allows **two minutes** of invocation/inspection in the frame;
the outer bridge allows **125 seconds**, including delivery. If either
deadline expires, the editor reports a debug timeout, rejects the late
result and retires the frame. Resume if still paused, run the action
explicitly to load a replacement, and re-arm before the next debug click.
Recovery does not replay the interrupted invocation or renew the grant.
Do not use the generated JS or a console call as a substitute for the real
action. These lengths apply only to this trusted local example, not the
normal packed host.

## Required QA gate

Complete the same [local scratch setup](validation.md#local-scratch-setup)
before running QA on a fresh machine:

```sh
bun run test:quickstart:dev-browser
bun run test:quickstart:packed
bun tests/quickstart/dev-human.ts  # real ~76s idle/pause ARB probe
```

The first two are required in root `bun run test:e2e`, in this order. The first
starts the actual opt-in editor and independent producer, drives its menu
in Chromium, and closes the producer. Chromium CDP resolves a requested
original TS line from the verified script's inline map, checks edited
`sourcesContent` and the script digest, and records the actual breakpoint
pause and locals during the next real click. CDP works in generated
coordinates internally; the test does not specify generated line numbers
or run a synthetic preparation invocation. It also checks denied demand,
sibling isolation, broken saves, superseded fetch cancellation, rejected
activation, same-length tampering with the original ETag, and bounded
cleanup of the owned frames, ports and parent port listeners. Controlled
expiry, frame and bridge timeouts, and role revocation during a real pause
check stale-reply rejection and recovery without replay. The real-time probe
separately runs the documented launcher command and waits 65 seconds after
the automatic swap, then inspects original TS locals for 11 seconds before
resuming to the real result. It also checks launcher SIGINT cleanup. These
are not general heap or leak tests. `PYLONS_CHROMIUM` may override
`/usr/bin/chromium` for both dev proofs. The packed proof builds the unchanged baseline author
sources and runs the normal install with no devhost reachable, including
both invocation orders and the unchanged editor hash.

## Boundary and limits

- The local operator file pins definitions, browser slots, and capabilities.
  The dev entry checks the producer's normalized definitions against those
  approvals; a catalog or feed cannot add a slot. The launcher owns the
  exact loopback peer, and authorization to follow an executable slot comes
  only from a valid click in the page's current **Editor** role. Merely
  reading a catalog or switching roles does not demand code. A newer
  observed digest for a demanded slot prepares automatically; a failed
  candidate waits for a new publication. Role revocation or a lost peer
  closes the local selection. If the producer process stopped, restart the
  launcher and use its new URL.
- The peer supplies the expected path, byte count and SHA-256. The editor
  streams at most the approved length (up to 512 KiB), requires that exact
  length and verifies SHA-256 before creating a frame. The transferred
  buffer is used to create the imported Blob without rewriting or refetching
  it. A digest binds bytes to the local descriptor; it is not publisher
  authentication and an untrusted peer could supply a different descriptor.
- One disposable opaque-origin frame owns one Core runtime, factory, and
  module cache. The parent bridge carries approved public metadata and
  bytes, bounded title text, and narrow results, not the parent invocation
  context, credential, or host context. The frame creates its own local
  fixture context and runs the existing factory and registration ABI.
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
