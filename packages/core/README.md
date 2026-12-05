# @pylons/core

Neutral lifecycle coordinator originally implemented under armada-0wq76.4.
Unpublished ESM and strict ES2022 declarations, version 0.0.0; no CJS promise.
The only runtime package dependency is exact @pylons/contracts 0.0.0.

`createRuntime` requires a verified authorization context, host-routed source, loader, admission
policy, clock, observer, diagnostics,
explicit operation bounds, supported contribution kinds, host providers, a shared
`createVersionOwnership()` owner for its process/module cache, and
security startup capability requirements. No permissive policy or clock default.
Bind route selection and credentials in the host or service before dispatch.
The source must supply a coherent, deeply immutable v3 plan. Core does not parse
wire input; it checks provenance against the verified authorization ID.

`refresh`, `metadata`, `startup`, `demand`, guarded `invoke`, `snapshots` and
`onState` do not expose raw provider handles. `invoke(capability, input, context)`
passes a fresh shallow-frozen envelope with linked cancellation and optional
opaque `hostContext` to `provider.invoke(input, context)`. Core does not authorize
callers or fabricate `denied`; a provider may return it. Artifact admission and
security startup readiness still gate dispatch. Opaque versions
and revisions use equality, not semver ranges or lexical ordering.

The last applied plan has no wall-clock expiry. A failed refresh is not a
withdrawal unless the source returns authoritative `unauthorized`. A host can
call `runtime.revoke()` to close admission, detach providers and cancel in-flight
work synchronously; the returned promise reports bounded cleanup. Only a new
host `refresh()` can recover through an authorized, coherently applied source
read. Hints cannot recover; pending work from before the fence cannot resume or
return a result. `shutdown()` is terminal.

For trusted local debugging only, explicitly import `createLocalDebugRuntime`
from `@pylons/core/local-debug`. Supply one locally constructed plan (a revision
and plugin definitions, operator bindings and config values), an explicit local
admission policy, and a host-owned `Cancellation`. The host must cancel that
lifetime when its frame retires or its role/grant is revoked. Cancellation closes
the runtime, discards pending invocation results, and cannot be undone by
`refresh()`; recovery requires a new explicitly created frame. Only provider
execution has no timer in this mode. Explicit `revoke()` also retires the fixed
plan; it cannot reattach to that runtime. Admission, loading,
activation and cleanup remain bounded. There is no `PlanSource` in this entry:
never use it to translate a wire plan or bypass source authority. Do not select
it for ordinary runtimes.

This is trusted in-process coordination, not a sandbox, unload guarantee,
distributed transaction, source resolver or action dispatcher. Noncooperative
plugin promises cannot be killed. Local packaging is not registry publication.
Source delivery remains subject to independent audit; do not adopt in Ghost.
See the repository's docs/core.md for planner semantics, ownership, limits and proof.
