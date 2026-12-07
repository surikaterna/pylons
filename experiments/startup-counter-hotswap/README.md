# Startup counter save-and-debug experiment

Private local server developer loop for `armada-if065`. Run from the repository root with installed Bun **1.4.2**, TypeScript **5.9.3**, and Node **26.13.0**. Bun owns the file watcher, build, event feed and count. The explicitly selected Node process hosts the actual `@pylons/core` runtime and optionally its inspector; it is not a Bun fallback. The experiment requires only contracts/core and installed workspace tools.

```sh
export PATH=/home/sprawl/.local/share/mise/installs/bun/1.4.2/bin:$PATH
export PYLONS_INSPECTOR_NODE="$HOME/.local/share/mise/installs/node/26.13.0/bin/node"
bun install --frozen-lockfile --offline --ignore-scripts
bun node_modules/typescript/bin/tsc -p packages/contracts/tsconfig.build.json
bun node_modules/typescript/bin/tsc -p packages/core/tsconfig.build.json
exp=experiments/startup-counter-hotswap
bun node_modules/.bin/biome check --config-path "$exp/biome.json" "$exp"
bun node_modules/typescript/bin/tsc -p "$exp/tsconfig.json"
bun "$exp/verify.ts"
bun "$exp/verify-safety.ts"
```

The verifier edits a scratch copy by atomic rename while the feed is running. It waits for B's activation **before** sending event 4, binds the breakpoint from the edited original TypeScript location, checks the script bytes loaded by the inspector, requires that V8 hits that breakpoint, maps the paused frame back to the original statement, and evaluates the real frame's `count`. It saves a broken edit while paused, resumes to 4, waits for the compiler rejection, rejects a replay of event 4, and verifies event 5 still uses B. Separate controls reject a compiling edit whose startup throws and force a paused child to exit on its deadline without committing an event. No browser, test transport substitute, `debugger` statement or stack-trace inference is involved.

The safety verifier holds a superseded candidate in cleanup, restores its exact bytes while the incumbent still owns the feed, then checks that the next scan activates the restored save exactly once before the next event. Unchanged compile failures and settled startup refusals are rejected once across subsequent scans while the incumbent serves. The verifier also checks ordinary and reply-shaped plugin logs, invalid control replies, failed/timed-out owned-resource cleanup, delayed load and activation (including work settling during rollback), and both CLI signals during initial activation. Terminal failures must reap the child, reject queued events without advancing count, and remove scratch.

## Reproduce interactively

1. Copy the handler so you can edit freely. In the first terminal, run:

   ```sh
   scratch=$(mktemp -d)
   cp "$exp/handler.ts" "$scratch/handler.ts"
   printf 'Edit: %s\n' "$scratch/handler.ts"
   PYLONS_COUNTER_SOURCE="$scratch/handler.ts" bun "$exp/dev.ts" --inspect
   # After quitting: rm "$scratch/handler.ts"; rmdir "$scratch"
   ```

2. Wait for `activated` with epoch 1. Enter `next` three times. In your editor, replace `const next = count + 1;` with `const next: number = 1 + count;` on `EDIT_HERE` and save. Wait for `activated` with epoch 2 and a different digest **without typing anything into the feed**.
3. Use Chromium `chrome://inspect/#devices`: configure the displayed `127.0.0.1:<port>` as a network target, then click **Inspect** for the Node target. In Sources (JavaScript source maps enabled), open the original scratch `handler.ts` (Ctrl+P), check that it contains `1 + count`, and click the gutter on `EDIT_HERE`. If the file list is ambiguous, select the source map for the **epoch 2** `.mjs` path from the activation line. The inspector may move the breakpoint to the initializer on the same line.
4. Enter `next` in the first terminal. Inspect local `count` in the paused frame: **3**. Remove the breakpoint and resume **within 30 seconds** of sending the event. The feed prints event 4 with count 4. Save invalid `const next: number = 1 +;`, wait for `save-rejected`, then enter `next` to see B handle event 5. `status` shows the current generation, count and last event; detach and enter `quit` when done. Omit `--inspect` for a normal session with no inspector listener.

## Ownership and limits

- One locally trusted service and one host feed. Each candidate gets its own ordinary Pylons runtime in the same child, sharing Core's version owner. The host constructs and parses an immutable v3 plan and inventory (with v2 config), awaits `runtime.apply(plan)`, then calls `runtime.startup()` to activate the provider. A content-addressed definition preserves Core's immutable identity rule; the host's epoch and applied plan revision distinguish activations. The loader verifies the exact emitted JS and embedded map bytes.
- Independent 50 ms source scans detect stable saves (including editor renames); rapid intermediate saves may coalesce. An event waits for a scan begun after it arrived. Activation, retire and delivery serialize: the candidate cannot take an event until ready and the incumbent is shut down, no plugin subscribes directly to the feed, and only the host commits a result matching the active epoch, digest and next event ID. Commands and replies are framed and correlated; the dedicated reply descriptor never reads stdout or stderr.
- A compile failure or a settled startup rejection with successful rollback leaves the incumbent in place. If candidate load or activation is still in flight at a deadline or when startup fails, rollback is ambiguous even if the operation settles during cleanup. The child exits and the host reaps it before serving any further events. Transport errors and failed cleanup also stop the session; restart to continue.
- This is a trusted, single-file transpile loop, not a full typecheck-on-save or module graph watcher. The checked-in TypeScript is checked by the explicit `tsc` command. The plan has no time-based expiry; the host retires the active runtime on replacement or session stop. Restart to reclaim evaluated modules. Process/module caching is **not** hot unload. State is in memory only. An unresponsive or paused child is killed on the reply deadline and the session stops; graceful shutdown is also bounded.
- The optional inspector binds only to loopback on a random port. It can execute code as the same user: do not forward or expose it. The private pipe, local plan, and content hash are not a sandbox or production trust model. No general HMR, MF transport, public package change, or Ghost integration is claimed.
