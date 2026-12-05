# Neutral lifecycle core — armada-0wq76.4

`@pylons/core` 0.0.0 ESM/declarations; no versioning, publication or Ghost
adoption. Core depends only on exact `@pylons/contracts` 0.0.0. For the later
host-routed cutover, see [v2 migration](migration-v2.md) and [size evidence](size.md).

## API and dispatch

`createRuntime(RuntimeOptions)` requires a verified authorization context,
host and opaque host contract version, source, loader, admission policy,
clock, observer, diagnostic sink, explicit bounds for source,
policy, load, activation, invocation, replacement and cleanup, supported contribution
kinds, security startup capabilities, externally ready host capabilities and a shared
version owner (`createVersionOwnership`). Share one owner across all coordinators
using a process/module cache; retain it after shutdown because code cannot be unloaded. Empty
security requirements must be explicit, never a permissive default. Options are
snapshotted; injected ports remain host-owned.

The returned runtime has `refresh`, metadata-only `metadata`, `startup`, `demand`,
guarded `invoke`, `snapshots`, `onState`, `revoke`, and `shutdown`. Metadata contains admitted
supported contributions, never private sideband. Call `refresh` before startup/demand.
`invoke` does not secretly perform demand: callers explicitly demand then invoke.
No provider handle is returned. Every invocation checks the current generation,
admission epoch, security providers, required readiness and artifact admission.
`invoke(capability, input, context)` calls `provider.invoke(input, context)` with
a fresh, shallow-frozen envelope containing linked cancellation and optional
opaque `hostContext`, forwarded unchanged by identity. No other caller fields
are forwarded. `denied` in a Core invocation result comes from the provider.
Caller authentication and authorization belong to the host/service, not Core.
`VerifiedContext` still binds plan and artifact admission; it is not a request credential.

For ordinary and local-debug Core, runtime construction registers each host
port with a copy of its capability tuple and the provider supplied at that
time. Core captures the `isReady` and `invoke` methods at construction and
calls them with their original host port and provider receivers. It does not
freeze those host-owned objects or reread their registration properties.
There is no API to replace a host registration in an existing runtime.

`isReady()` must synchronously read already-established state. It must not
change routing or any port's readiness (including another port's) while
answering. Hosts can change readiness outside the query. Core rechecks that
the same port is the unique ready target at provider entry and before accepting
the result; two ports remain distinct even if they share a provider. These are
samples, not atomic polls, and do not detect a loss and regain between checks.
Use explicit revocation to fence admission and cancel in-flight work.

## Planner and eligibility semantics

Nodes are selected extensions, or one declaration-only presence node for a selection
with zero entries, within a runtime-local generation. Definition-level
dependencies apply to every selected node; extension dependencies add edges. Required
plugin dependencies need the exact enabled/admitted definition and require **every** selected
entry to be eligible and initialize. An unsupported or policy-denied selected sibling blocks
the dependent before load; an eligible subset cannot satisfy the plugin requirement.
Declaration-only presence does not provide a ready capability. Optional dependencies still
do not force activation or block required readiness.
Required capabilities need exactly one eligible selected exact-contract-version provider
or exactly one externally ready host provider. Ambiguity fails; registration order cannot
choose a winner. Versions are opaque equality tokens, **not semver ranges**.

Self-plugin and self-readiness edges are cycles. Reachability distinguishes cycle members
from downstream blocked nodes without blocking unrelated usable graphs. Ordinary dispatch
checks required closure before load and initializes required dependencies in resolved edge
order before their dependents; it does not enumerate topological layers. The internal graph
helper can compute deterministic layers explicitly, preserving input order within each layer.
Policy, host compatibility and unsupported required contributions reject before evaluation.
Optional edges never force lazy activation or create a required failure; unavailable optional
targets and unsupported kinds diagnose through fixed safe categories. No automatic enablement
or legacy helper.

## Temporal ownership

Each selected generation has one flight. Demand callers hold individual cancellation
leases; startup holds durable interest. One cancellation cannot abort another caller's
work. Last-lease abandonment before readiness cancels/closes the old generation; later
demand gets a new identity. Ready instances belong to the generation until revocation.
Plugins may register declared capabilities only while their factory activation is pending,
including after an `await` within the factory. Registrations are provisional until activation
and required readiness succeed. Core seals registration when it observes factory settlement,
before post-activation admission and ready observers. A retained registrar then returns
`activation-ended`; cancelled or closed generations return `closed-generation`.
Disposal is idempotent and only withdraws that exact registration. A plugin can dispose and
re-register a declared key during activation, but cannot replace a live provider. Disposing
a published registration withdraws it once, using the same declared capability tuple as its
ready event.
Resources must be handed to `resources.own` immediately, including partial initialization.
Resource identity is deduplicated within that generation, including an instance also owned
as a resource. All cleanup attempts start independently; throw, typed failure or configured
timeout cannot skip other disposers. Late resources and successful late instances are cleaned.

Revocation and shutdown synchronously close admission, detach providers and cancel work before
returning a promise for bounded cleanup. Publication checks the current generation, admission
epoch and policy. A revocation inside loading, activating or ready observation prevents the
next loader call, factory call or provider publication, respectively, and stops stale state
fanout. Observer/logging failures are isolated. Snapshots and
diagnostics carry safe typed states/codes, not configs, input documents, raw errors or stacks.
`snapshots()` describes current plan selections, including disabled, blocked, and
restart-required selections, not installation history. During apply it keeps the
prior coherent view. Once a selection is removed, its terminal state and any provider
withdrawal remain observable as events, not as a retained snapshot. Revocation and
shutdown still report terminal states for selected entries. Removing a selection
does not release its process-wide code reservation.

## Refresh and limitations

Rereads serialize and coalesce using local request tokens, never revision sorting. The host
routes the `PlanSource`; Core expects one deeply immutable, coherent plan and does not
reparse successful reads. An HTTP or other wire source must parse before success. Core
checks provenance against the verified authorization ID. A bound source may publish payload-free
invalidation hints to prompt a reread. The last applied plan has no wall-clock expiry; ordinary
refresh failures leave it in place. The host can withdraw it through `runtime.revoke()`, for
example when its own timed grant expires. An authoritative `unauthorized` source result also
revokes, even if a hint superseded its read token in the same epoch. A result from a prior
epoch cannot fence recovered state. An adapter's metadata-only denial is not itself a Core
revocation.
Revocation is a runtime-wide latch, including empty plans, externally ready host
targets and external security providers. It cancels the current admission epoch and closes
plugin generations. Startup, metadata, demand, provider resolution and protected invocation
fail closed. In-flight invocation guards retain their original epoch and cannot publish a late
result after revocation, even if a subsequent authorized read has already restored admission.
Revocation advances the read and admission epochs before cancellation callbacks can run.
Only a new explicit host `refresh()` can recover: it waits for retirement, performs a new
source read and applies a still-current authorized plan coherently. Hints are ignored while
revoked and during recovery. Read or preparation failure leaves admission revoked; a renewed
revocation cancels recovery. Revoked plugin instances require fresh activation even for the
same revision. Ordinary hints can supersede preparation, but cannot interrupt a replacement
already applying. Revocation and terminal shutdown can interrupt it. Other runtimes remain
independent even with the same grant, plugin and generation labels. A fixed local-debug
frame cannot recover through refresh; the host must construct a new frame.

Desired and applied revisions differ until actual supported replacement returns the exact
candidate applied revision. Replacement pauses admission/readiness, including dependents.
Unsupported replacement is restart-required; failed/mismatched results do not advance applied.
Disable/revocation withdraw even an instance pending restart. Superseded replacement cannot
publish; a later authoritative reread controls recovery. Changed evaluated artifact/definition
identities cannot silently reuse the previous version: the mandatory shared version owner
rejects conflicts before load across coordinators and after shutdown. Composition must share
that owner for its process/module cache; Core does not provide isolated module
namespaces or process-wide unload. Per-host physical bindings may differ; definition versions
remain process-owner-wide opaque identities.

Bounds are supplied host policy, not universal duration assumptions. Noncooperative promises
cannot be killed. Retirement joins acquired cleanup, including resources that arrive while it
is draining. Later acquisition is still cleaned and diagnosed, but cannot retroactively change
a settled cleanup result. Trusted publishers
can bypass in-process APIs; namespacing is not a sandbox. No RPC, intent framework, source
precedence resolver, HTTP/MF adapter, logger vendor or UI was added.

### Request-local invocation deadline ownership — armada-44vqo

Ordinary provider execution has an invocation-local watchdog. Its deadline
latches its outcome before synchronously cancelling that call's local context and releasing
owned parent subscriptions/timers. Cooperative work therefore observes cancellation **before**
the timeout result returns, without waiting for a later caller cancellation or runtime shutdown.
Provider timeout remains `provider-failed` even if cancellation callbacks synchronously settle
work, cancel the caller, or shut down the runtime. Artifact admission still uses the policy
bound; a timeout there does not enter a provider. Earlier caller/shutdown/revocation cancellation
retains its own outcome and readiness checks. Local-debug provider execution has no watchdog.
Generic source/load/activation/replacement/cleanup boundaries are unchanged.

Successful, typed-failure and rejected completed operations are not spuriously cancelled.
Their local links are disposed only after actual settlement. Abandoned operations instead
retain permanently latched cancellation when links are released. Each invocation owns its own
signal: timeout does not cancel the caller, another request, a shared generation, or coordinator.
Core owns this propagation, **not** the provider's interval/socket/resource disposal. Providers
and hosts release those resources cooperatively. Ignoring cancellation can still leave work
running; late resolution/rejection is consumed without changing the latched public result or
publishing into a recovered generation. No forced termination or sandbox guarantee is added.

Deterministic core regressions and the original public-API real-clock probe exercise timeout
before external cancellation, held artifact admission, reentry, isolation, late settlement and cleanup.
The probe requires cooperative interval release before shutdown/caller controls and reports
zero fallback cleanups on a passing run. It is a correction proof, **not** the .7 D01–D09 demo.
The separate core PATCH changeset accompanies the existing initial MINOR; versions remain
0.0.0 and their combined future intent remains 0.1.0, without versioning or publication.

## Packaging and provenance

Root inventory allows only exact contracts/core public manifests plus existing private harness
manifests. Contracts closure keeps its original exact profile; core adds a separate profile.
Actual Bun tarballs install in a clean consumer with only a core direct dependency. A **consumer-
only local override** resolves the unpublished exact-version contracts dependency to its actual
sibling tarball; packed/installed runtime manifests remain registry-exact, never workspace/file/link.
This is explicitly not registry-resolution evidence. Consumers run real ESM and strict ES2022,
types[], skipLibCheck=false NodeNext/Bundler checks. The current installed graph is
Core and Contracts only; Contracts has no runtime dependencies.

Runtime reference `146f7336a3e70412e764c07e566edcbf54803836`, exact Ghost inputs:
`packages/plugin-system/src/{event-emitter,capability-registry,capability-validation,compatibility}.ts`,
`packages/shell/src/plugin-activation-plan.ts`,
`packages/plugin-system/test/event-emitter.test.mjs`, and
`apps/shell/test/plugin-capability-registry.test.mjs`. No whole files were copied.
Emitter subscription/removal/fanout concepts were adapted with terminal disposal and exception
isolation. Registry validation/enablement concepts were rewritten with exact version/ambiguity
and provisional readiness. Compatibility characterization explicitly rejects interpreting the
canonical opaque version as Ghost's semver range. Planner ideas were rewritten: unlike the
source, self and missing edges cannot disappear, and downstream nodes are not mislabeled cycle
members. These are intentional non-equivalences, not a passing Ghost baseline claim.

Source docs remain `6169eb215dadbafd547096edef87240911648344`; local extraction plan/handoff
are uncommitted planning inputs, not fabricated SHA links. Implementation base is verified/pushed
`424eff39c9dcc2388aae78c25fc51f63ff8f1eff` in bd-created `worktrees/core`,
`feature/pylons-core`. Owner-approved MIT Copyright (c) Surikaterna applies to new/adapted owned
source; third-party terms are unchanged. The original proposal restoration checks remain intact.
