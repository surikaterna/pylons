---
"@pylons/core": major
---

Replace `runtime.refresh()`, the `source` option and `bounds.source` with
explicit host acquisition followed by `runtime.apply(plan)`. Apply accepts
only the exact `ParsedResolvedPlan` from Core's Contracts instance with matching
authorization ID, without cloning. It processes calls FIFO with separate
outcomes. Re-parse transferred data at receiving ingress before building
identity-keyed policy/loader tables. Failed or stale reads stay outside
Core; rejected preparation leaves the last applied plan in place.
`runtime.revoke()` fences pending applies and admission and then reports
bounded cleanup. A new host-authorized apply after revocation can recover;
shutdown is terminal. A fixed local-debug runtime exposes `prepared` instead
of `refresh` or `apply`; await it before explicit startup or demand. A retired
frame cannot recover. Remove
`InvocationAuthority`, `AuthorizationRequest` and `options.authority` from both
runtime entries. Caller authorization belongs at the host/service boundary;
artifact admission and security startup readiness still gate dispatch. Ordinary
provider execution remains bounded. `snapshots()` reflects current plan selections;
removed selections report retirement through lifecycle events, not stopped tombstones.

Host capability registrations are fixed at runtime construction: Core copies
the capability tuple and captures the provider and method bindings. Update
readiness state outside `isReady()`; the method is a synchronous read-only
query, not a way to change routing. Dispatch rechecks the same unique ready
target at entry and result acceptance, not continuously between those checks.

Plugin provider registration is activation-only, including asynchronous work
awaited by the factory. Retained ports reject registration before post-activation
admission and publication; disposal withdraws only the exact registration and
cannot remove a successor registered during activation.
