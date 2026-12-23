# Customer selection control — armada-62r3d.6

Run `bash experiments/customer-workspace/state/check.sh all` for the neutral
checks, six Chromium cases and [benchmark receipt](receipt.md). Use
`benchmark` instead of `all` to skip the interactive cases. Both require the
browser pins below plus system gzip and Brotli. No package or Core change.

**Decision: default to the feed.** A surviving chooser already covers view
remounts and records-provider swaps. Opt into the host session only when the
chooser itself must restart without losing the user's place. That buys one
compatible handoff, not automatic reader migration, and requires the host
to own admission identity, serialization and failure handling. Keep React
at an existing UI leaf; don't introduce it for selection.

For example, in the neutral fixture:

```ts
const owner = startChooser();
const details = owner.details(); // pass only this to the details pane
try {
  await details.next(); // 1, revision 0
  owner.chooser.setFilter("2"); // local text only; no feed event
  owner.chooser.select(2);
  await details.next(); // 2, revision 1
} finally {
  await details.return();
  owner.dispose();
  await owner.finishRetirement();
}
```

In React type `2` to narrow the buttons, then click **Customer 2** to
publish. The filter uses `useState`, not the neutral fixture's text field.
To roll back retention, unmount both roots, close the session, discard
all handles, start a fresh chooser and reconnect both readers. Expect a
reset, not restoration. Drop the projections for direct iterator consumers.
Use only trusted local code and data: neither frozen snapshots nor these
same-window handles sandbox authors; Chromium runs without its sandbox.

Run `bash experiments/customer-workspace/state/check.sh feed` from the worktree
root for the baseline, or `bash experiments/customer-workspace/state/check.sh session`
for both paths. Linux x64; mise Bun 1.4.2 and unpacked Bun cache entries for TypeScript
5.9.3 and Biome 2.4.13. No installs; private `/var/tmp` scratch only.

One chooser owns selection and local filter text. Give each details view
only its own `details()` iterator, never the chooser. As in M1, first pull
attaches before sampling; a change during sampling dirties the next pull.
Revisions describe latest state, not a replay log. Return closes one reader;
owner disposal ends all readers, including unresolved setup. A feed-only owner
starts at customer 1, revision 0, empty filter and requires fresh readers.

## Optional host session

The host keeps one `CustomerSession` per independent chooser slot. Only the
host calls `replace` or terminal `close`. Give the chooser its write handle
and each observer a separate iterator as above. On tenant admission the host
mints a fresh `Symbol`, not a tenant-name lookup. Reuse that incarnation only
within the admission. A compatible restart matches tenant, incarnation,
workspace, logical owner and schema. It copies only customer ID and revision
(2 at revision 1 stays selected; choosing 1 advances to revision 2).
Any mismatch resets to 1 at revision 0. No history or provider results.

Staging has no successor handle; failure leaves the incumbent live. Replacements
are serialized by rejecting overlap. Each generation is a distinct owner object
with irreversible disposal, even for identical scope. Disposal revokes before
detaching readers and before awaiting retirement. Uncertain retirement closes
the slot permanently. Readers complete immediately, but replacement waits for
outstanding setup to release its acquisition successfully before publication.
If sampling and cleanup both fail, the pull rejects with both errors. Delayed
reads and writes cannot publish after disposal. Readers must explicitly reconnect.
`selectAfter` and the transition hooks model delays and failures in this probe.

This same-window control tests lifecycle and visibility, not isolation from
untrusted code. The neutral checks compile without DOM or React.

## Optional React leaf

Run `bash experiments/customer-workspace/state/check.sh browser` for both
neutral controls plus system Chromium (`/usr/bin/chromium`). Requires the M3
UI cache pins, playwright-core 1.63.0, @types/node 26.6.3 and undici-types
8.9.0. The private scratch build extracts M2 metadata and binds only the
local records handler through M4's guarded RC2 router. No dev server or downloads.

Each root gets its own `useSyncExternalStore` projection. It caches the
frozen feed item by identity and returns its iterator on last unsubscribe.
Only the chooser gets `select`; its filter is component-local. Remounting
both roots keeps selection but clears the filter. Restart disconnects both:
explicit reconnect shows 1/revision 0 for feed versus 2/revision 3 for session.
Choosing **Feed** or **Session** instead retires the current owner and starts
fresh, even when choosing the same mode again. Reconnect with **Connect**.

Replacing just the provider keeps both readers and the chooser intact.
Every provider starts a new runtime and admission, even for the same source
digest. The check holds guarded results before publication across replacement
and A → B → A, then requires stale rejection and fresh lookup counts.
Shutdown checks reader returns, subscriptions, pending calls and provider
starts/stops. This is a same-window fixture, not persistence or a benchmark.
