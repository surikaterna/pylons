# @pylons/core

Neutral lifecycle coordinator originally implemented under armada-0wq76.4.
Release candidate **0.1.0-rc.1**: ESM and strict ES2022 declarations; no CJS promise.
The only runtime package dependency is `@pylons/contracts` pinned to **0.1.0-rc.1**.

## Host methods (unreleased relative to published RC1)

Use matching candidate builds, not the npm RC1 pair. Import `invokeHostMethod`,
`createHostRuntime` and `createClock` from `@pylons/core/host`, not the root.
For a single `method(): Promise<void>`, `await invokeHostMethod(options)`
returns `{ result, cleanup }` after disposal. Success carries `null`. Inspect
both outcomes: `cleanup-failed` or `cleanup-timeout` is separate from the
method result. See `examples/host-capability/gallery.ts` in the source tree.

For repeated JSON calls, use `createHostRuntime` with the same options but
replace `method` with a Contracts `provider`. The first ready `invoke(input)`
prepares an empty plan shared by later calls. Only that host capability is
available; there is no plugin loading or public `apply`. The provider receives
linked cancellation, unlike the zero-argument method. End the scope with
`await runtime.dispose()` in `finally` and inspect its result. Lifetime
cancellation also starts disposal; repeated disposal shares the same promise.
Revocation and shutdown start without waiting for each other.

Supply a capability, host, verified `authorizationId`, live synchronous
`authorized` and `isReady` checks, and a host-owned `lifetime` (for example
`fromAbortSignal` from `@pylons/contracts/abort`). An ID is not a grant.
Abort on grant loss or replacement, even if access may return. Recheck before
publishing synchronously after an await. Loss of readiness can yield
`unavailable`; a successful call is not permanent permission to publish.

`createClock(globalThis)` adapts `performance.now`, `setTimeout` and
`clearTimeout`. Use whole milliseconds **1..2147483647** for `invocationMs`
(provider boundary) and `cleanupMs` (waiting for both fences). Timers need
a responsive event loop; neither bounds the entire host lifetime. No retry,
forced stop or rollback of side effects is provided.

Only for `!result.success && result.error.code === "provider-failed"` read
`result.error.reason`. A proven throw or rejection gives `exception`; a
winning invocation timer gives `timeout`, even if a provider cancellation
listener then aborts the lifetime. Don't infer a reason when absent (for
example a provider returned the failure or timer registration failed).
This detail is specific to the host helpers, not root `Runtime.invoke`.

## Plan-based runtime

`createRuntime(options)` takes `RuntimeOptions`: a verified `context`, `host`
and `hostContractVersion`, a `loader`, artifact admission `policy`, `clock`,
`observer`, `diagnostics`, `bounds`, `supportedContributionKinds`,
`hostCapabilities`, `securityStartupCapabilities` and a `versionOwnership`
owner. Pass empty lists explicitly when those capabilities or kinds are unused.
Share one `createVersionOwnership()` result across runtimes using the same
module cache. All six bounds (policy, load, activation, invocation, replacement
and cleanup) are positive finite milliseconds. There is no source option.

Acquire metadata in the host. Parse untrusted input with Contracts, check host
authority and that the request/session is still current, then
`await runtime.apply(plan)`. Pass the exact `ParsedResolvedPlan` object returned
by the same Contracts module instance that Core uses. Core rejects an
unrecognized object or a mismatched verified authorization ID as `invalid-plan`
(`plan-invalid` diagnostic), before artifact policy. Core does not parse or
copy the plan and preserves installation and binding identity. Failed or stale
reads do not call Core.
Apply is FIFO, with a separate outcome per call, and does not activate plugins.
After a successful apply, use `startup()` or explicit `demand()` as appropriate.

Cloning, serializing, crossing a worker boundary or using a separate Contracts
copy loses recognition in the receiving runtime. Re-parse at receiving ingress,
**before** building identity-keyed policy/loader tables, then pass that result
unchanged. Do not re-parse on each apply. Share one Contracts instance across
the host, adapters and Core. Native unbundled ESM loads the Contracts parser
dependency graph; a bundler can tree-shake unused readers in a Core-only bundle
but must preserve the shared instance for callers that parse.

`metadata`, `startup`, `demand`, guarded `invoke`, `snapshots` and
`onState` do not expose raw provider handles. `invoke(capability, input, context)`
passes a fresh shallow-frozen envelope with linked cancellation and optional
opaque `hostContext` to `provider.invoke(input, context)`. Core does not authorize
callers or fabricate `denied`; a provider may return it. Artifact admission and
security startup readiness still gate dispatch. Opaque versions
and revisions use equality, not semver ranges or lexical ordering.

The last applied plan has no wall-clock expiry. A failed metadata read does not
withdraw it. A host can
call `runtime.revoke()` to close admission, detach providers and cancel in-flight
work synchronously; the returned promise reports bounded cleanup. A new
host-authorized `apply` after the fence can recover once retirement has drained;
pre-fence work cannot resume or return a result. `shutdown()` is terminal.
`snapshots()` shows current selections; observe lifecycle events for retirement
history.

For trusted local debugging only, explicitly import `createLocalDebugRuntime`
from `@pylons/core/local-debug`. Supply one locally constructed plan (a revision
and plugin definitions, operator bindings and config values), an explicit local
admission policy, and a host-owned `Cancellation`. Await `frame.prepared`, then
explicitly demand or start providers. The host must cancel that
lifetime when its frame retires or its role/grant is revoked. Cancellation closes
the runtime and discards pending invocation results. A frame has no `apply`;
recovery requires a new explicitly created frame. Only provider
execution has no timer in this mode. Explicit `revoke()` also retires the fixed
plan; it cannot reattach to that runtime. Admission, loading,
activation and cleanup remain bounded:
never use it to translate a wire plan or bypass source authority. Do not select
it for ordinary runtimes.

This is trusted in-process coordination, not a sandbox, unload guarantee,
distributed transaction, source resolver or action dispatcher. Noncooperative
plugin promises cannot be killed. Local packaging is not registry publication.
Source delivery remains subject to independent audit; do not adopt in Ghost.
See the repository's docs/core.md for planner semantics, ownership, limits and proof.
