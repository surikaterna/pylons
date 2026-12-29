# Customer request trial — armada-62r3d.2

From the Pylons worktree root on Linux x64:

```sh
bash experiments/customer-workspace/check.sh
```

Requires Bash, Git, tar, timeout, mise-installed Node 26.13.0, Bun 1.4.2 and 1.3.11,
and the exact unpacked Bun cache entries listed in `check.sh` (default
`~/.bun/install/cache`, or set `BUN_INSTALL_CACHE_DIR`). No install or
network step. The runner archives Pylons RC2
`819cdb0bc6b474eaabc9df4e19a1872e3e9c4240` and `/home/sprawl/projects/scomp`
`4a4dd43a39a8038033b62577bcfae70b624374da` into private `/var/tmp`
scratch and copies this experiment. No Ghost inputs are executed.

The peer build runs its TS 6.0.2 project references under Bun 1.3.11.
It copies emitted ESM entries to the manifests' `.mjs` paths and places
client, core and types together in the scratch consumer's `node_modules`.
This tests local resolution, **not** published packages or tsup output.
The host runs Bun 1.4.2, Biome 2.4.13 and strict TS 5.9.3 Bundler resolution
with declaration checking enabled.

## M1 decision against the M0 gates

**Keep direct dispatch as the default.** At the pins above, the client
matched the direct rename fences and survived a real save and an original
TypeScript breakpoint without reconnecting. Plugin callers reached both
destinations. Cancellation, feed teardown and signal delivery needed
explicit host ownership; the proxy did not supply lifecycle semantics.
The host still owns authorization and the only write. No second registry
or mandatory Core dependency was needed.

Keep sComPR only as a private comparison until a concrete author workflow
justifies the extra binding, facade and transport. One payload plus optional
options is the runtime calling convention; never resolve the proxy itself
(`then` is a route). The strict scratch consumer is not published-peer
evidence. The **unary** browser delta was +2,439 raw / +734 gzip / +658
Brotli bytes. There is no cost estimate here for signals, feeds, plugin
callers or Ghost. The Node save/debug result is not browser HMR.

Stop on a failed control, lost safety/debug parity or ambiguous teardown.
Fence dispatch, reconcile the last committed revision, then restart a
clean session on the direct path; never shadow or replay a write to recover
an acknowledgement. Independent review is still required. This comparison
does not qualify release sizes, resolve Ghost shell gates or authorize adoption.

## Host → plugin request

The direct matrix must pass first. Each path starts from revision zero.
One token-bound client proxy stays behind a non-thenable interface;
only its method result is awaited. Both paths use the same guarded Core
invocation. The fixture loader binds in-memory build labels, not files.
Distinct plugin IDs share one version owner and capability. The harness
serially shuts down A before starting B; failed retirement stops the trial.
This is deterministic replacement, **not HMR** or uninterrupted service.

The barrier holds a successful proposal after Core returns but before
the host's only write. Trials check replacement, competing revision,
lost acknowledgement without retry, caller disposal, grant revocation,
expiry at a synthetic host deadline, and policy denial. Compare exact
provider traces, rejected calls, record state and acknowledged revisions.
Expiry fences publication; it is not a transport cancellation timer.

## Plugin caller → host and plugin caller → plugin

`verify-caller.ts` runs seven additional Bun trials. Each trusted caller
has its own parsed startup plan and RC2 runtime. Its in-memory loader
checks the caller label, not artifact bytes. During activation `caller.ts`
injects one typed `connect` function into the consumer. The harness drives
the resulting plugin actions and retains clients for negative tests. The
consumer gets neither the runtime nor the grant controller. Each activation
owns fresh authority; RC2 resource cleanup aborts its outbound lifetime.
The host can independently revoke that caller's grant to both destinations.

`outbound.ts` binds one stable sComPR client per destination. Both use
`Customers.renameCustomer` and guarded `runtime.invoke`. The host route
uses an RC2 host capability on the caller runtime (`host/<trimmed name>`).
The plugin route selects the current separate A/B runtime on every call.
All runtimes share version ownership. Both routes propose names; only the
host writes the shared record and acknowledges its revision. It checks
caller readiness, lifetime, grant and record revision at entry and commit,
plus runtime identity and generation for the replaceable provider.

The trials hold A's result across serial replacement, dispose and reactivate
the same caller ID while a sibling survives, observe cancellation inside
each blocked provider before release, revoke a grant at commit, race the
two routes on one revision and lose acknowledgements after writes. They
check stale clients, exact attempts on lost acknowledgements and retained
state. These are local unary calls, not feeds, signals, save/debug trials
for plugin callers, or part of the browser cost comparison. No public
contract changes or plugin isolation are implied.

## One scoped Customer feed

`verify-feed.ts` adds eight Bun trials. `watchCustomer()` binds one local
sComPR client and transport to the activated caller and current provider
generation. The caller receives a non-thenable iterator, not the provider.
For each value the host captures a frozen record copy and asks RC2 to
invoke the fixture's separate `read-customer` capability (JSON ID in,
boolean permission out). The host checks caller readiness, lifetime,
grant and provider identity/generation again before publication. Neither
the iterator nor a callback crosses the Core invocation boundary.

The first pull attaches before sampling. Commits from either rename route
mark the subscription dirty, including during authorization. A write
during setup is already in the first sample; one during a held read is
visible on the next pull. Slow readers get latest state, not a log of
every revision. Only one outstanding `next()` is supported.

At the pinned revision `scomp-result.ts` forwards `return()` only if
setup has already supplied an iterator. `feed.ts` therefore owns close
outside that wrapper: return, disposal, grant loss or provider retirement
settles pending pulls as done, cancels guarded reads and returns the local
source once, even if acquired later. The source detaches synchronously;
this is not a protocol for fallible remote teardown. Replacement ends
the feed; the caller must explicitly subscribe again.

The trials hold setup across return and replacement, race writes with
setup and initial authorization, revoke during a blocked read, and check
listener and acquisition/return counts. Refused caller activation leaves
retained actions unusable. Setup rejection and failed guarded reads reject
the pull, then end the iterator. Fresh subscriptions start independently.
The browser comparison below includes the optional plan declaration path,
not the feed transport or its cost.

## Plugin → host notification

`signal.ts` binds `notices.customerViewed("one")` through the real client.
The fixed transport route defines a signal, not the `Promise<void>` type.
The host accepts only one outstanding notice. It resolves delivery with
`undefined` at entry to the guarded RC2 host provider, not at enqueue or
handler completion. Unlike `renameCustomer`, this never writes a Customer
or acknowledges a revision. A busy slot rejects rather than queuing.

`verify-signal.ts` blocks the handler in six trials. Invalid input and an
unavailable capability reject before entry. After acceptance, each trace
has one entry and one terminal observation: completion, provider failure
(throw or 2 s timeout), or cancellation/unavailability on revocation,
disposal or host close. The latter four fences including timeout drain
before the blocked handler is released. Retained senders cannot bypass
lost authority. The harness checks for unhandled rejections, retries and
stale completion after release. Cancellation bounds guarded work, not
arbitrary handler code; only the guarded observer can record completion.
This is neither durable delivery nor a pattern for irreversible effects.

## Trusted local save trial

`verify-save.ts` then runs a separate direct control before the client.
Each trial edits a private copy of `customer.ts` at one path. Saving means
an explicit awaited write, compile and install, not a watcher. TS checks
the edited file and emits a single ESM artifact with the absolute original
file URL and source text in an inline map. The binding uses the emitted
bytes' SHA-256; the loader checks those bytes before dynamic import.
This assumes trusted code, serialized saves and an exclusive scratch tree,
not isolation from malicious plugins or concurrent filesystem writers.

While A's second result waits at the commit barrier, B changes the proposal
to `B/<id>/<expectedRevision>/<trimmed name>`. The host stages a separate
ready Core runtime, clears dispatch, shuts down A, then publishes B before
releasing the stale result. The same API and customer survive. A type error
and a settled C activation refusal leave B serving. A separate never-settling
A cleanup hits Core's 2 s cleanup bound: discard B, stop dispatch and require
a fresh workspace. This is a finite trial, not unloading the ESM cache.

## Automatic local save trial

After the Bun trials, the runner bundles only the scratch `client.ts` for
Node to resolve the peer graph's extensionless imports. On Node 26.13.0,
`watch.ts` watches the containing directory so replacing `customer.ts` by
rename does not strand a watch on the old inode. It filters by filename,
coalesces notifications for 30 ms and serializes snapshot compilation,
staging and replacement. Identical active source skips the swap. The writer
only writes or renames; `next` observes a matching completion (8 s bound)
before the next call. A write returning is **not** a readiness guarantee.

`verify-watch.ts` checks that an invalid edit leaves A callable, a normal
write recovers to B, an identical atomic replacement does not restart B,
and a rapid burst settles on D through the same client. Close stops the
watch, cancels pending timers, releases observers and drains started work
before host shutdown. The process has a 25 s cap; each watcher allows at
most eight compile attempts. This trusted single-file Linux proof assumes
delivered filesystem events, not lossless monitoring, dependency watching,
module eviction or production HMR.

## Original TypeScript breakpoint after explicit and watched saves

Node 26.13.0 runs
`verify-debug.ts` with `--enable-source-maps`; the provider remains a
separately compiled, unbundled ESM file. In each trial one sComPR client
renames the customer to Ada through A, then calls B after either an explicit
save or a watched atomic replacement. No intervening invocation triggers B.

An inspector worker attaches to the main thread without a listening port.
The trial finds the edited `const proposed` declaration in B's original
`customer.ts`, uses Node's loaded map to set a generated breakpoint and
checks the exact script bytes, breakpoint ID and paused top-frame location.
The hit must map back inside that declaration. No `debugger` statement is
inserted. The worker reads raw input, parsed request (`" Bea "`, revision
1), version and lifecycle trace on the paused frame and observes resume.
Before invocation and again at the post-resume commit barrier the record
must still be Ada at revision 1. One B invocation must produce one revision
2 acknowledgement and `B/one/1/Bea`, then B must stop.

The worker bounds inspection at 5 s; Core's 2 s invocation bound is
unchanged. The runner caps the two inspector trials together at 35 s and
removes its scratch tree. This short automated breakpoint is not a human-length
pause. Other call directions and feeds are separate.

## Controlled cost comparison

```sh
bash experiments/customer-workspace/check.sh benchmark
```

Same scratch setup, pins and checks as above, plus GNU gzip 1.15 and
Brotli 1.2.0. Observed on Linux 7.2.15-1-omarchy x86_64, Ryzen 7 9800X3D.
No timing pass/fail thresholds. This measures a private local operation,
not Ghost, network transfer, a remote peer or a release budget.

Both entries open a fresh `GuardedWorkspace`, install the same static
`customer.ts` A and expose the same async rename. Direct binds the host;
the candidate additionally needs the typed token, fixed transport route,
payload check and promise facade in `client.ts`, bound once per workspace.
Call sites and provider edits are identical. Neither skips parsed plan,
startup, policy, Core invocation, generation checks or the host write.
The host role remains `server` even when bundling for browser APIs. The
in-memory loader binds a SHA-256 of the included factory's function text;
this is an identity check, not independent artifact verification. The
watched loader still checks actual emitted bytes. Node fixtures and the
commit barrier live in `host.ts`, outside the shared workspace.

### Single minified browser ESM, bytes

| Entry | Inputs | Raw | Gzip | Brotli |
| --- | ---: | ---: | ---: | ---: |
| Direct | 37 | 45867 | 13423 | 12210 |
| Candidate | 43 | 48306 | 14157 | 12868 |
| Candidate minus direct | +6 | +2439 | +734 | +658 |

`measure-size.ts` runs Bun 1.4.2 twice per entry, compares bytes and
sorted metafile inputs, rejects external imports and unexpected inputs,
and prints the full paths. Compression uses stdin (`gzip -n -9 -c`,
`brotli -q 11 -c`) on each whole file. Repeated raw SHA-256:

```text
direct    2a6c4a60b96be9f9c2731cc057b34b360eeaffc68bd62c6371a8a1c88b433f15
candidate 56b56445e04b8176b329f485e8611811a218c4948ae147cd83e82d7167fa1df0
```

Both include entry, browser, workspace, provider, request and customer,
plus `@pylons/core` (22 inputs) and `@pylons/contracts` (9). Candidate
adds local client, `@scompr/client` (3) and `@scompr/core` (2).
`@scompr/types` is present for compilation but absent from browser inputs.
No Node, compiler, watcher, inspector, test or timing harness modules.
These are compiler ESM inputs, not the standalone tsup probes.

### Elapsed time, one run

| Path | n | Min | Median | p95 | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Direct first (µs) | 20 | 23.78 | 28.06 | 96.45 | 582.62 |
| Candidate first (µs) | 20 | 25.10 | 28.98 | 112.69 | 1005.89 |
| Direct steady (µs) | 10000 | 9.90 | 11.05 | 17.68 | 140.21 |
| Candidate steady (µs) | 10000 | 10.09 | 11.02 | 27.88 | 124.10 |
| Direct save (ms) | 6 | 110.92 | 115.61 | 156.26 | 156.26 |
| Candidate save (ms) | 6 | 107.71 | 112.60 | 128.25 | 128.25 |

Node 26.13.0 executes the exact measured bundles in one process, not a
browser. Each pair alternates order, starting direct. `performance.now()`
spans method call through awaited acknowledgement, excluding import,
startup, binding, input creation and assertions. First means first on a
fresh ready workspace, not cold process. Then discard 100 calls and pool
500 serial calls per workspace. Check each trimmed alternating name,
revision, acknowledgement and invocation trace, then policy denial,
disposal and shutdown. Quantiles use nearest rank (lower median).

Separate Node watch process, six alternating-order pairs, fresh host,
watcher and private directory per trial. The harness rejects reused A or B
module URLs. A separate `NODE_DEBUG=esm` run confirmed 24 provider
translations (two per directory); the timings above exclude debug logging.
Removing each directory does not evict modules from Node's ESM cache.
After a successful A write, time from starting the B
temporary file write through atomic rename, notification, 30 ms debounce,
TS compile, map and artifact checks, fresh B import, startup, A shutdown and observed B
publication. Assert lifecycle and retained record before calling B, then
check B's effect through the same API. The client isn't on the save path.
Small samples (save p95 is max), shared JIT, GC, filesystem caches and
scheduling limit interpretation. Similar call medians and higher observed
client p95 do not establish a speed advantage or a fixed latency penalty.
The extra bytes are reproducible; this one route alone doesn't demonstrate
a DX gain to justify them. Retain the direct control.
